# Private owner preview and published diner parity

Before publication, the owner's authenticated prepared snapshot is sent in memory
to a same-origin diner-draft.html iframe. That document imports the published
diner's adapter, menu/detail/search/save/comparison renderer, fonts and styles.
There is no second approximation of diner cards or ingredient layout. The parent
keeps its existing publish controls and exact prepared revision identity.

The frame accepts messages only from its own parent on the same origin. Opening
its URL directly shows no menu. No draft data or staff credential goes into a URL,
local storage, a public menu bundle or analytics. Saves inside the frame are
memory-only. Approved ingredient decorations use the existing artwork catalogue;
unreviewed candidates are visible only in the owner's separate review controls.

Logo, card/detail photos and portion artwork are fetched through the authenticated prepared-asset API,
deduplicated into blob URLs, and revoked when the owner leaves. Original source
identities and manifest URLs remain canonical. Asset loaders use the private blob
transport map, preserving captured-angle bindings, strict portion schemas and
byte/hash validation. After publication,
the same phone switches to the diner URL returned by the publication API.
The public menu renderer and publication gates remain unchanged.

Cloudflare owner/auth routes retain frame-ancestors none. Only the data-free draft
frame allows same-origin embedding, with no-store. The draft entry is included in
normal and PR-preview console builds. Browser coverage checks card/detail UI,
private photo loading, exact prepared revision, and explicit publishing at 390px
and 1440px. Live hosting and real provider acceptance are separate from synthetic
local browser/API tests.
