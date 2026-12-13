# DaBible integration

## Ownership and storage boundaries

- DaBible remains the source of its Bible text and Yoruba audio.
- Daily Love for Jesus does not mirror or seed DaBible's Bible collection into Neon, Supabase, Vercel storage, or the repository.
- The web client requests only the selected text chapter through the same-origin NestJS API; the backend fetches that chapter from DaBible and returns it without importing or mirroring the collection.
- The web client caches the active text chapter in IndexedDB. Users can remove an individual cached chapter; a saved chapter is never represented as an entire translation download.
- Web audio playback points directly to DaBible. Downloaded audio bytes are stored in a separate browser IndexedDB database, one MP3 Blob per book/chapter.
- The mobile client fetches only the selected Yoruba text chapter. Downloaded audio is stored as one MP3 file per book/chapter in the app-private documents directory; AsyncStorage stores metadata only.
- Neither platform uploads offline files to the application backend.

## Languages and availability

- English text remains the existing KJV reader option.
- Yoruba text is loaded from DaBible's public chapter text files, with a numbered line per verse. The backend proxy validates the requested book/chapter, applies a timeout and response-size limit, and converts provider failures into controlled API errors.
- DaBible's repository exposes Yoruba audio paths at `https://developers.dabible.com/audio/yoruba/{Book}/{Book}_NNN.mp3`.
- No English audio endpoint is assumed. The application must not construct an English audio URL until DaBible documents and verifies one.

## Download and playback

- Yorùbá text is streamed through the same-origin backend chapter endpoint; it is not stored in the application database.
- Audio streaming uses the official DaBible audio URL.
- Web IndexedDB audio download uses a CORS-enabled fetch because JavaScript must read MP3 bytes before storing a Blob. If DaBible does not grant CORS access, playback may still work in an HTML audio element, but in-app IndexedDB download cannot be completed; the UI must report that accurately. Do not proxy the full audio through the Daily Love backend.
- Mobile uses Expo FileSystem to download the MP3 to app-private storage and Expo AV to play either the local file or the remote stream.
- Downloads are verified as non-empty files before metadata is written. Deleting a chapter removes its local file/Blob and metadata.
- The storage index is rebuildable from local files/IndexedDB. It is not account data and is not synchronized to Supabase or Neon.

## Operational constraints

- Audio and text availability depend on DaBible's server and its CORS/HTTP behavior. The integration must show a clear unavailable/retry state instead of silently switching to unverified third-party mirrors.
- Do not import or redistribute the DaBible dataset or audio assets into this repository.
- Keep this integration isolated from authentication, devotional, community, and database schemas.

## Permission checkpoint before production

DaBible's official product page and mobile app listing describe chapter downloads, offline listening, and deleting unwanted downloaded chapters. That confirms the intended end-user workflow in DaBible's own apps; it does not itself grant a third-party app permission to reuse or redistribute the recordings. The public site states all rights reserved, and no explicit audio-content licence was located in the repository. Before enabling this integration for public users, obtain written confirmation from DaBible that direct streaming and user-initiated chapter downloads from their servers are permitted in Daily Love for Jesus. Until then, keep this integration in the draft branch and do not release it.
