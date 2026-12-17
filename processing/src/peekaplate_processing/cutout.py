"""Bounded local segmentation. Only alpha changes; RGB food pixels are retained.

Inference runs in a disposable subprocess so hangs cannot occupy API workers forever.
Dish cutouts default to ``isnet-general-use`` with guarded plate-preservation
refinement; ingredient icons explicitly keep the lightweight ``u2netp`` path.
U2NET_HOME may point to a pre-provisioned cache; rembg downloads public weights on first use.
"""
import argparse
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image
from peekaplate_processing.errors import ExtractionError

DISH_MODEL = 'isnet-general-use'
ICON_MODEL = 'u2netp'
MODEL = DISH_MODEL
SUPPORTED_MODELS = frozenset({DISH_MODEL, ICON_MODEL})
ENGINE = 'rembg-2.0.67'
REFINEMENT_VERSION = 'isnet-hybrid-v1'


def _fill_holes(mask_bool, cv2, np):
    """Fill enclosed interior holes without requiring SciPy."""
    inverted = (~mask_bool).astype(np.uint8)
    n_labels, labels = cv2.connectedComponents(inverted)
    if n_labels <= 1:
        return mask_bool
    border_labels = set()
    border_labels.update(np.unique(labels[0, :]).tolist())
    border_labels.update(np.unique(labels[-1, :]).tolist())
    border_labels.update(np.unique(labels[:, 0]).tolist())
    border_labels.update(np.unique(labels[:, -1]).tolist())
    border_labels.discard(0)
    if not border_labels:
        return np.ones_like(mask_bool, dtype=bool)
    exterior = np.isin(labels, list(border_labels))
    return ~exterior


def _border_touch_count(mask_bool):
    h, w = mask_bool.shape
    min_run_h = max(2, int(0.02 * w))
    min_run_v = max(2, int(0.02 * h))
    touches = 0
    if mask_bool[0, :].sum() >= min_run_h:
        touches += 1
    if mask_bool[-1, :].sum() >= min_run_h:
        touches += 1
    if mask_bool[:, 0].sum() >= min_run_v:
        touches += 1
    if mask_bool[:, -1].sum() >= min_run_v:
        touches += 1
    return touches


def _guided_filter_gray(guide_gray, src, radius, eps, cv2):
    """Fast O(N) box-filter guided filter for edge-aligned anti-aliased alpha."""
    ksize = (2 * radius + 1, 2 * radius + 1)
    mean_i = cv2.boxFilter(guide_gray, cv2.CV_32F, ksize)
    mean_p = cv2.boxFilter(src, cv2.CV_32F, ksize)
    corr_i = cv2.boxFilter(guide_gray * guide_gray, cv2.CV_32F, ksize)
    corr_ip = cv2.boxFilter(guide_gray * src, cv2.CV_32F, ksize)
    var_i = corr_i - mean_i * mean_i
    cov_ip = corr_ip - mean_i * mean_p
    a = cov_ip / (var_i + eps)
    b = mean_p - a * mean_i
    mean_a = cv2.boxFilter(a, cv2.CV_32F, ksize)
    mean_b = cv2.boxFilter(b, cv2.CV_32F, ksize)
    return mean_a * guide_gray + mean_b


def _keep_largest_component(raw_mask, cv2, np):
    """Drop detached prop islands while preserving native soft edges of the main dish."""
    n_cc, labels = cv2.connectedComponents((raw_mask >= 24).astype(np.uint8))
    if n_cc <= 2:
        return raw_mask.copy()
    best_lbl = max(range(1, n_cc), key=lambda idx: float(raw_mask[labels == idx].sum()))
    lcc = labels == best_lbl
    halo = cv2.dilate(
        lcc.astype(np.uint8),
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)),
    ) > 0
    return np.where(halo, raw_mask, 0).astype(np.uint8)


def _keep_seed_overlapping_components(candidate, seed, cv2, np):
    n_labels, labels = cv2.connectedComponents(candidate.astype(np.uint8))
    if n_labels <= 1:
        return candidate
    overlapping = np.unique(labels[seed & (labels > 0)])
    if len(overlapping) == 0:
        return np.zeros_like(candidate, dtype=bool)
    return np.isin(labels, overlapping)


def _solidify_interior(mask, cv2, np):
    """Make enclosed interior haze opaque while keeping native anti-aliased outer edges."""
    hard = mask >= 128
    if not hard.any():
        return mask
    filled = _fill_holes(hard, cv2, np)
    k = max(5, (min(mask.shape) // 80) | 1)
    inner = cv2.erode(
        filled.astype(np.uint8),
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)),
    ) > 0
    out = mask.copy()
    out[inner & ((mask >= 96) | (~hard))] = 255
    return out


def _fit_plate_ellipse(mask_bool, cv2, np):
    """Iteratively fit an outlier-rejected ellipse to the outer vessel contour."""
    h, w = mask_bool.shape
    contours, _ = cv2.findContours(
        mask_bool.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE
    )
    if not contours:
        return None, 0.0
    cnt = max(contours, key=cv2.contourArea)
    if len(cnt) < 40:
        return None, 0.0
    try:
        ell = cv2.fitEllipse(cnt)
    except cv2.error:
        return None, 0.0
    (cx, cy), (ew, eh), angle = ell
    if not (
        np.isfinite([cx, cy, ew, eh, angle]).all()
        and ew > 30
        and eh > 30
        and max(ew, eh) <= max(h, w) * 1.15
    ):
        return None, 0.0
    pts = cnt.reshape(-1, 2).astype(np.float64)
    for _ in range(3):
        (cx, cy), (ew, eh), angle = ell
        rad = np.deg2rad(angle)
        cos_a, sin_a = np.cos(rad), np.sin(rad)
        dx = pts[:, 0] - cx
        dy = pts[:, 1] - cy
        rx = dx * cos_a + dy * sin_a
        ry = -dx * sin_a + dy * cos_a
        norm_r = np.sqrt((rx / (ew * 0.5)) ** 2 + (ry / (eh * 0.5)) ** 2)
        radial_err = np.abs(norm_r - 1.0)
        med_err = float(np.median(radial_err))
        inliers = pts[radial_err <= max(0.02, med_err * 1.8)]
        if len(inliers) < 30 or len(inliers) < int(0.65 * len(pts)):
            break
        try:
            ell2 = cv2.fitEllipse(inliers.astype(np.float32).reshape(-1, 1, 2))
            (cx2, cy2), (ew2, eh2), angle2 = ell2
            if (
                np.isfinite([cx2, cy2, ew2, eh2, angle2]).all()
                and ew2 > 30
                and eh2 > 30
                and max(ew2, eh2) <= max(h, w) * 1.15
            ):
                ell = ell2
        except cv2.error:
            break
    ell_mask = np.zeros((h, w), dtype=np.uint8)
    cv2.ellipse(ell_mask, ell, 1, -1)
    ell_bool = ell_mask > 0
    iou = float((mask_bool & ell_bool).sum()) / float(max(1, (mask_bool | ell_bool).sum()))
    return ell_bool, iou


def _apply_guided_edge_smoothing(rgb, mask_bool, cv2, np, *, radius=3):
    guide_gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    gf = _guided_filter_gray(guide_gray, mask_bool.astype(np.float32), radius=radius, eps=1e-3, cv2=cv2)
    band_k = 2 * radius + 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (band_k, band_k))
    edge_band = (
        cv2.dilate(mask_bool.astype(np.uint8), kernel)
        - cv2.erode(mask_bool.astype(np.uint8), kernel)
    ) > 0
    return np.where(edge_band, np.clip(gf, 0.0, 1.0) * 255.0, mask_bool.astype(np.float32) * 255.0)


def _refine_studio_background(rgb, lab, lcc_mask, bg_median, border_dists, cv2, np):
    """Separate uniform studio light-gray backdrops while keeping white/cream plates solid.

    Restricts outward expansion beyond the model seed to light neutral ceramic pixels so
    connected cast shadows or colored props touching a correctly masked dark bowl are not
    pulled back into the foreground.
    """
    h, w = lcc_mask.shape
    seed_bin = lcc_mask >= 128
    seed_area = float(seed_bin.mean())
    dist = np.linalg.norm(lab - bg_median, axis=2)
    ab_dist = np.linalg.norm(lab[:, :, 1:] - bg_median[1:], axis=2)
    chroma = np.linalg.norm(lab[:, :, 1:] - 128.0, axis=2)
    bg_L = float(bg_median[0])
    p95 = float(np.percentile(border_dists, 95)) if len(border_dists) else 4.0
    thresh = min(16.0, max(5.0, p95 * 1.45 + 2.0))

    erode_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    seed_protected = cv2.erode((lcc_mask >= 224).astype(np.uint8), erode_kernel) > 0
    # Treat backdrop-colored pixels AND neutral cast shadows darker than the backdrop as background.
    shadow_ab_thresh = max(8.0, p95 * 1.45 + 4.0)
    studio_shadow = (lab[:, :, 0] < bg_L - 4.0) & (ab_dist <= shadow_ab_thresh) & (~seed_bin)
    bg_cand = ((dist <= thresh) | studio_shadow) & (~seed_protected)

    _, labels = cv2.connectedComponents(bg_cand.astype(np.uint8))
    border_labels = set()
    border_labels.update(np.unique(labels[0, :]).tolist())
    border_labels.update(np.unique(labels[-1, :]).tolist())
    border_labels.update(np.unique(labels[:, 0]).tolist())
    border_labels.update(np.unique(labels[:, -1]).tolist())
    border_labels.discard(0)
    if not border_labels:
        return None

    non_bg = ~np.isin(labels, list(border_labels))
    # Only allow outward expansion beyond the seed into light neutral vessel pixels (white/cream plates),
    # never into dark shadows or colored props that ISNet already excluded.
    light_vessel = (lab[:, :, 0] >= bg_L - 12.0) & (chroma <= 28.0)
    fg_cand = seed_bin | (non_bg & light_vessel)
    fg_cand = _keep_seed_overlapping_components(fg_cand, seed_bin, cv2, np)
    fg_cand = _fill_holes(fg_cand, cv2, np)

    close_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    fg_cand = cv2.morphologyEx(fg_cand.astype(np.uint8), cv2.MORPH_CLOSE, close_kernel) > 0
    fg_cand = _fill_holes(fg_cand, cv2, np)

    fg_area = float(fg_cand.mean())
    max_allowed = min(0.85, max(seed_area * 3.5, seed_area + 0.35))
    if fg_area < seed_area * 0.90 or fg_area > max_allowed:
        return None
    seed_touches = _border_touch_count(seed_bin)
    refined_touches = _border_touch_count(fg_cand)
    if refined_touches > 2 and refined_touches > seed_touches:
        return None

    soft = _apply_guided_edge_smoothing(rgb, fg_cand, cv2, np, radius=1)
    soft = np.where(fg_cand, np.maximum(soft, lcc_mask.astype(np.float32)), soft)
    return np.clip(np.rint(soft), 0, 255).astype(np.uint8)


def _recover_light_tabletop_plate(rgb, lab, lcc_mask, plate_L, plate_ab, plate_chroma, cv2, np):
    """Recover faded light/cream plate rims without pulling in touching napkins or shadows."""
    h, w = lcc_mask.shape
    hard = lcc_mask >= 128
    hard_area = float(hard.mean())

    dab = np.linalg.norm(lab[:, :, 1:] - plate_ab, axis=2)

    lab_blur = cv2.GaussianBlur(lab, (5, 5), 0)
    gx = cv2.Sobel(lab_blur[:, :, 0], cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(lab_blur[:, :, 0], cv2.CV_32F, 0, 1, ksize=3)
    grad_L = np.hypot(gx, gy)
    gax = cv2.Sobel(lab_blur[:, :, 1], cv2.CV_32F, 1, 0, ksize=3)
    gay = cv2.Sobel(lab_blur[:, :, 1], cv2.CV_32F, 0, 1, ksize=3)
    gbx = cv2.Sobel(lab_blur[:, :, 2], cv2.CV_32F, 1, 0, ksize=3)
    gby = cv2.Sobel(lab_blur[:, :, 2], cv2.CV_32F, 0, 1, ksize=3)
    grad = np.hypot(grad_L, np.hypot(np.hypot(gax, gay), np.hypot(gbx, gby)))

    plate_color = (
        (lab[:, :, 0] >= max(125.0, plate_L - 65.0))
        & (lab[:, :, 0] <= min(255.0, plate_L + 40.0))
        & (dab <= max(11.0, plate_chroma * 0.75 + 7.0))
    )

    barrier_3 = cv2.dilate((grad >= 16.0).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0

    pad = max(4, min(h, w) // 40)
    border = np.zeros((h, w), dtype=bool)
    border[:pad, :] = True
    border[-pad:, :] = True
    border[:, :pad] = True
    border[:, -pad:] = True
    border_bg = border & (lcc_mask < 16)

    plate_seed = (lcc_mask >= 16) & plate_color
    search_r = max(24, int(0.20 * min(h, w))) | 1
    search_zone = cv2.dilate(
        (lcc_mask >= 16).astype(np.uint8),
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (search_r, search_r)),
    ) > 0

    cand = plate_color & (~barrier_3) & search_zone
    _, c_labels = cv2.connectedComponents(cand.astype(np.uint8))
    hit_labels = np.unique(c_labels[plate_seed & (c_labels > 0)])
    border_c_labels = set(np.unique(c_labels[border_bg]).tolist())
    border_c_labels.discard(0)
    valid_labels = [lbl for lbl in hit_labels if lbl not in border_c_labels]
    plate_grown = np.isin(c_labels, valid_labels)

    plate_grown_exp = cv2.dilate(
        plate_grown.astype(np.uint8),
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)),
    ) > 0

    combined = hard | (lcc_mask >= 48) | plate_grown_exp
    close_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    combined = cv2.morphologyEx(combined.astype(np.uint8), cv2.MORPH_CLOSE, close_k) > 0
    combined = _fill_holes(combined, cv2, np)
    n_f, f_labels = cv2.connectedComponents(combined.astype(np.uint8))
    if n_f > 1:
        best_f = max(range(1, n_f), key=lambda idx: int((f_labels == idx).sum()))
        combined = f_labels == best_f

    ell_pre, iou_pre = _fit_plate_ellipse(combined, cv2, np)
    if ell_pre is not None and iou_pre >= 0.92:
        combined = _fill_holes(ell_pre | (lcc_mask >= 180), cv2, np)
        band_r = max(3, int(round(min(h, w) * 0.008))) | 1
    else:
        band_r = max(5, int(round(min(h, w) * 0.012))) | 1

    band_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (band_r * 2 + 1, band_r * 2 + 1))
    sure_fg = cv2.erode(combined.astype(np.uint8), band_k) > 0
    sure_bg = ~(cv2.dilate(combined.astype(np.uint8), band_k) > 0)
    border_props = np.isin(c_labels, list(border_c_labels)) if border_c_labels else np.zeros((h, w), dtype=bool)
    if border_c_labels:
        sure_bg = sure_bg | (border_props & (~sure_fg))

    if sure_fg.any() and sure_bg.any():
        gc = np.where(combined, cv2.GC_PR_FGD, cv2.GC_PR_BGD).astype(np.uint8)
        gc[sure_fg] = cv2.GC_FGD
        gc[sure_bg] = cv2.GC_BGD
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        cv2.grabCut(
            bgr,
            gc,
            None,
            np.zeros((1, 65), dtype=np.float64),
            np.zeros((1, 65), dtype=np.float64),
            2,
            cv2.GC_INIT_WITH_MASK,
        )
        gc_fg = (gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD)
        n_f, f_labels = cv2.connectedComponents(gc_fg.astype(np.uint8))
        if n_f > 1:
            best_f = max(range(1, n_f), key=lambda idx: int((f_labels == idx).sum()))
            gc_fg = f_labels == best_f
        gc_fg = _fill_holes(gc_fg, cv2, np)
        ell_post, iou_post = _fit_plate_ellipse(gc_fg, cv2, np)
        if ell_post is not None and iou_post >= 0.94:
            keep_rim = gc_fg | (plate_color & (~border_props))
            keep_rim = cv2.dilate(keep_rim.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
            combined = _fill_holes((ell_post & keep_rim) | (lcc_mask >= 180), cv2, np)
        else:
            combined = gc_fg

    fg_area = float(combined.mean())
    if fg_area < hard_area * 0.92 or fg_area > min(0.88, hard_area * 2.4):
        return None
    seed_touches = _border_touch_count(hard)
    refined_touches = _border_touch_count(combined)
    if refined_touches > 2 and refined_touches > seed_touches:
        return None

    soft = _apply_guided_edge_smoothing(rgb, combined, cv2, np, radius=3)
    return np.clip(np.rint(soft), 0, 255).astype(np.uint8)


def refine_dish_mask(rgb, raw_mask):
    """Guarded ISNet hybrid refinement: LCC cleanup + studio/tabletop plate preservation."""
    import cv2
    import numpy as np

    if rgb.ndim != 3 or rgb.shape[2] != 3 or raw_mask.shape != rgb.shape[:2]:
        return raw_mask

    h, w = raw_mask.shape
    lcc = _keep_largest_component(raw_mask, cv2, np)
    seed_bin = lcc >= 128
    seed_area = float(seed_bin.mean())
    if seed_area < 0.005 or seed_area > 0.92:
        return lcc

    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    pad = max(4, min(h, w) // 40)
    border_mask = np.zeros((h, w), dtype=bool)
    border_mask[:pad, :] = True
    border_mask[-pad:, :] = True
    border_mask[:, :pad] = True
    border_mask[:, -pad:] = True
    border_sample = border_mask & (lcc < 32)

    if border_sample.sum() >= 32:
        border_lab = lab[border_sample]
        bg_median = np.median(border_lab, axis=0)
        border_dists = np.linalg.norm(border_lab - bg_median, axis=1)
        bg_std = np.std(border_lab, axis=0)
        is_uniform_studio = (
            float(np.linalg.norm(bg_std)) < 10.0
            and float(np.percentile(border_dists, 90)) < 12.0
        )
        if is_uniform_studio:
            studio = _refine_studio_background(rgb, lab, lcc, bg_median, border_dists, cv2, np)
            if studio is not None:
                return studio
            return _solidify_interior(lcc, cv2, np)

    mid_band = (lcc >= 16) & (lcc < 128)
    mid_sample = (lcc >= 16) & (lcc < 160)
    if float(mid_band.mean()) >= 0.012 and int(mid_sample.sum()) >= 100:
        plate_lab = lab[mid_sample]
        plate_L = float(np.median(plate_lab[:, 0]))
        plate_ab = np.median(plate_lab[:, 1:], axis=0)
        plate_chroma = float(np.linalg.norm(plate_ab - 128.0))
        if plate_L >= 140.0:
            recovered = _recover_light_tabletop_plate(
                rgb, lab, lcc, plate_L, plate_ab, plate_chroma, cv2, np
            )
            if recovered is not None:
                return recovered

    return _solidify_interior(lcc, cv2, np)


def automatic_mask(image, *, timeout=180, model=DISH_MODEL, refine=None):
    if model not in SUPPORTED_MODELS:
        raise ExtractionError('Unsupported automatic cutout model.')
    use_refinement = (model == DISH_MODEL) if refine is None else bool(refine)
    with tempfile.TemporaryDirectory(prefix='peekaplate-cutout-') as directory:
        root = Path(directory)
        # Bound inference and its intermediate files while retaining source aspect ratio.
        with image.convert('RGB') as rgb:
            rgb.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
            rgb.save(root / 'input.png')
        command = [sys.executable, '-m', 'peekaplate_processing.cutout', '--model', model]
        if use_refinement:
            command.append('--refine')
        command.append(str(root))
        try:
            # Disable Numba JIT so importing rembg does not spend >60s/180s compiling
            # unused pymatting alpha-matting kernels in each disposable subprocess,
            # and keep ONNX intra-op threads at 1 to avoid oversubscribing 0.5 vCPU.
            result = subprocess.run(command,
                timeout=timeout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                env={**os.environ, 'OMP_NUM_THREADS': '1', 'NUMBA_DISABLE_JIT': '1'}, check=False)
            if result.returncode or (root / 'mask.png').stat().st_size > 2_000_000:
                raise ValueError('Segmentation failed')
            metadata = json.loads((root / 'model.json').read_text())
            with Image.open(root / 'mask.png') as mask:
                if mask.mode != 'L' or max(mask.size) > 1024:
                    raise ValueError('Invalid model mask')
                mask.load()
                # Reject degenerate output; a retained photo remains the safe fallback.
                if mask.getextrema()[0] > 32 or mask.getextrema()[1] < 224:
                    raise ValueError('No separated subject')
                with mask.resize(image.size, Image.Resampling.LANCZOS) as full:
                    full = full.point(lambda x: 0 if x < 8 else 255 if x > 247 else x)
                    try:
                        output = io.BytesIO()
                        full.save(output, format='PNG')
                    finally:
                        full.close()
            return output.getvalue(), metadata
        except (OSError, ValueError, subprocess.TimeoutExpired):
            raise ExtractionError('Automatic cutout unavailable; original photo retained.') from None


def _download_model_path(model):
    if model == DISH_MODEL:
        from rembg.sessions.dis_general_use import DisSession
        return Path(DisSession.download_models())
    if model == ICON_MODEL:
        from rembg.sessions.u2netp import U2netpSession
        return Path(U2netpSession.download_models())
    raise ValueError(f'Unsupported cutout model: {model}')


def worker(directory, *, model=DISH_MODEL, refine=False):
    if model not in SUPPORTED_MODELS:
        raise ValueError(f'Unsupported cutout model: {model}')
    os.environ.setdefault('OMP_NUM_THREADS', '1')
    os.environ.setdefault('NUMBA_DISABLE_JIT', '1')
    from rembg import new_session, remove
    root = Path(directory)
    session = new_session(model, providers=['CPUExecutionProvider'])
    model_path = _download_model_path(model)
    with model_path.open('rb') as handle:
        model_hash = hashlib.file_digest(handle, 'sha256').hexdigest()
    refinement_applied = False
    with Image.open(root / 'input.png') as source:
        mask = remove(source, session=session, only_mask=True)
        del session
        try:
            mask_l = mask.convert('L')
        finally:
            mask.close()
        try:
            if refine:
                try:
                    import numpy as np
                    rgb_arr = np.asarray(source.convert('RGB'))
                    refined_arr = refine_dish_mask(rgb_arr, np.asarray(mask_l))
                    refined_img = Image.fromarray(refined_arr, mode='L')
                    try:
                        refined_img.save(root / 'mask.png')
                    finally:
                        refined_img.close()
                    refinement_applied = True
                except Exception:
                    mask_l.save(root / 'mask.png')
            else:
                mask_l.save(root / 'mask.png')
        finally:
            mask_l.close()
    metadata = {'engine': ENGINE, 'model': model, 'model_sha256': model_hash, 'inference_edge': 1024}
    if refinement_applied:
        metadata['refinement'] = REFINEMENT_VERSION
    (root / 'model.json').write_text(json.dumps(metadata))


def _main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', default=DISH_MODEL, choices=sorted(SUPPORTED_MODELS))
    parser.add_argument('--refine', action='store_true')
    parser.add_argument('directory')
    args = parser.parse_args(argv)
    worker(args.directory, model=args.model, refine=args.refine)


if __name__ == '__main__':
    _main()
