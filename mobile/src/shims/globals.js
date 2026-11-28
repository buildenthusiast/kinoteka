// подават се на lib/*.js вместо глобалните на Node
import { Buffer } from 'buffer';
import { fetch } from './fetch.js';
export const process = { platform: 'android', env: {}, versions: {}, resourcesPath: '', nextTick: (f, ...a) => setTimeout(() => f(...a), 0) };
export { Buffer, fetch };
