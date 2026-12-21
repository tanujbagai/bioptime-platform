/* Entry point of `npm run api:start` (and of api/hosted.ts without BIOPTIME_PROFILE): the server as it is, configured
   by the environment (api/serve.ts). */
import { startServer } from './serve.js';

startServer().catch((e) => { console.error(e); process.exit(1); });
