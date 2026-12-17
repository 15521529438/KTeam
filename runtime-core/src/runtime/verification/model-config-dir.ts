import {AsyncLocalStorage} from 'node:async_hooks';
import {isAbsolute} from 'node:path';

const bound=new AsyncLocalStorage<string>();

/** Keep one test or request on its own model config directory while other work
 * mutates the process environment. Unset contexts keep reading the environment. */
export function bindModelConfigDir<T>(dir:string,run:()=>T):T{
 if(typeof dir!=='string'||!isAbsolute(dir)||dir.includes('\0'))throw Error('model_config_dir_invalid');
 return bound.run(dir,run);
}

export function modelConfigDirectoryOverride():string|undefined{
 return bound.getStore()??process.env.KTEAM_MODEL_CONFIG_DIR;
}
