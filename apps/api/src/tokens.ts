// Names used to ask Nest for a shared dependency, e.g. @Inject(DB).
export const CONFIG = Symbol("CONFIG");
export const DB = Symbol("DB");
export const REDIS = Symbol("REDIS");
export const MAPS = Symbol("MAPS");
export const LLM = Symbol("LLM");
export const QUEUE = Symbol("QUEUE"); // BullMQ queue of runs for the worker
export const TRANSFER = Symbol("TRANSFER"); // trusted source that confirms a property transfer happened
