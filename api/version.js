import { versionEndpoint } from '../server/http.js';

export default { fetch: (request) => versionEndpoint(request) };
