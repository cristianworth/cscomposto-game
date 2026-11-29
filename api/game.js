import { gameEndpoint } from '../server/http.js';
import { createUpstashStore } from '../server/redis.js';

export default { fetch: gameEndpoint(createUpstashStore()) };
