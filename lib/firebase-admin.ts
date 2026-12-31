import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { normalizePrivateKeyString, parseFirebaseServiceAccountJson } from "./firebase-cert";

function getAdminApp() {
  if (getApps().length) return getApps()[0];

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (serviceAccountJson) {
    return initializeApp({ credential: cert(parseFirebaseServiceAccountJson(serviceAccountJson)) });
  }

  const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  if (serviceAccountPath) {
    const resolvedPath = resolve(process.cwd(), serviceAccountPath);
    if (!existsSync(resolvedPath)) {
      throw new Error(`Firebase service-account file was not found at "${resolvedPath}".`);
    }
    return initializeApp({
      credential: cert(parseFirebaseServiceAccountJson(readFileSync(resolvedPath, "utf8"))),
    });
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY;
  const privateKey = typeof rawPrivateKey === "string"
    ? normalizePrivateKeyString(rawPrivateKey)
    : undefined;
  if (!projectId || !clientEmail || !privateKey) {
    throw new Error("Firebase Admin credentials are not configured.");
  }

  return initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
}

export function adminServices() {
  const app = getAdminApp();
  return { auth: getAuth(app), db: getFirestore(app), messaging: getMessaging(app) };
}
