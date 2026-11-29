export function getFirebaseProjectId() {
  return process.env.FIREBASE_PROJECT_ID?.trim() || undefined;
}

export function firebaseIssuer(projectId: string) {
  return `https://securetoken.google.com/${projectId}`;
}
