/**
 * Whether this browser was signed in last time. Firebase takes a moment to restore the session, and without this
 * a signed-out visitor would see the workspace skeleton first and only then the sign-in screen.
 */
const KEY = "corridorqa.signedIn";

/** Runs before paint on a full load: hides the auth-pending skeleton for visitors who weren't signed in. */
export const SIGNED_IN_SCRIPT = `try{var l=localStorage;if(l.getItem("${KEY}")!=="1"&&l.getItem("corridorqa.preview")!=="1"&&!/[?&]demo(=|&|$)/.test(location.search))document.documentElement.dataset.signedOut=""}catch(e){}`;

export function readSignedInHint() {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function saveSignedInHint(signedIn: boolean) {
  try {
    if (signedIn) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
  } catch {
    // Without storage the skeleton shows first, as it did before.
  }
  if (signedIn) delete document.documentElement.dataset.signedOut;
  else document.documentElement.dataset.signedOut = "";
}
