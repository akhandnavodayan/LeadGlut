import { getApp, getApps, initializeApp } from "firebase/app";
import {
  browserPopupRedirectResolver,
  FacebookAuthProvider,
  getAuth,
  GoogleAuthProvider,
  reauthenticateWithPopup,
  signInWithPopup,
  type AuthProvider,
  type User,
} from "firebase/auth";
import { resolveFirebaseAuthDomain } from "./firebase-auth-config";

const authDomain = resolveFirebaseAuthDomain({
  hostname: typeof window !== "undefined" ? window.location.host : "",
  envAuthDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  sameOriginFlag: process.env.NEXT_PUBLIC_FIREBASE_SAME_ORIGIN_AUTH,
});

const firebaseConfig = {
  apiKey: "AIzaSyB8aUvgg2TgnQD5K4LYzg-r7-RUH5g0LFY",
  authDomain,
  projectId: "leadglut",
  storageBucket: "leadglut.firebasestorage.app",
  messagingSenderId: "746172814704",
  appId: "1:746172814704:web:776a2d6cd4c4ed043e2bb5",
  measurementId: "G-GJKCZZT91L",
};

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

export const auth = getAuth(app);

/**
 * Creates a Google provider pinned to explicit account selection so multi-account
 * users are always prompted without navigating the primary tab away.
 */
export function createGoogleAuthProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return provider;
}

export function createFacebookAuthProvider(): FacebookAuthProvider {
  const provider = new FacebookAuthProvider();
  provider.addScope("email");
  return provider;
}

export function signInWithSocialPopup(provider: AuthProvider) {
  return signInWithPopup(auth, provider, browserPopupRedirectResolver);
}

export function reauthenticateWithSocialPopup(user: User, provider: AuthProvider) {
  return reauthenticateWithPopup(user, provider, browserPopupRedirectResolver);
}
