import type { AuthConfig } from "convex/server";
import { firebaseIssuer, getFirebaseProjectId } from "./lib/firebase";

function resolveProjectId() {
  try {
    return getFirebaseProjectId();
  } catch (error) {
    // Convex throws on a missing env read while loading auth.config.ts.
    if (error instanceof Error && error.message.includes("Environment variable FIREBASE_PROJECT_ID")) {
      return undefined;
    }
    throw error;
  }
}

const projectId = resolveProjectId();

export default {
  providers: projectId ? [
    {
      type: "customJwt",
      algorithm: "RS256",
      issuer: firebaseIssuer(projectId),
      applicationID: projectId,
      jwks: "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
    },
  ] : [],
} satisfies AuthConfig;
