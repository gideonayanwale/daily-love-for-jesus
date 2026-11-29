// Keep the browser client typed against the actual server router. This is a type-only
// import, so server implementation modules are erased from the browser bundle.
export type { AppRouter } from "../../api/router";
