type FirebaseModule = typeof import("./firebase");

let loaded: FirebaseModule | null = null;
let request: Promise<FirebaseModule> | null = null;

/** Firebase Auth loads after the first paint; sign-in actions and the session listener share this one chunk. */
export function loadFirebase() {
  request ??= import("./firebase").then((module) => {
    loaded = module;
    return module;
  }).catch((error: unknown) => {
    request = null;
    throw error;
  });
  return request;
}

export function getLoadedFirebase() {
  return loaded;
}
