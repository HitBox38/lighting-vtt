/* eslint-disable react-refresh/only-export-components -- the preview server has hot reload off */
// Stands in for `@clerk/react` in the preview server: always signed in.
import type { ReactNode } from "react";

type Children = { children?: ReactNode };
const user = { id: "preview-user", fullName: "Preview DM", username: "preview", primaryEmailAddress: null };
const auth = { isLoaded: true, isSignedIn: true, userId: user.id, sessionId: "preview-session", getToken: async () => "preview" };
const clerk = { openSignIn() {}, signOut() {} };
const userState = { isLoaded: true, isSignedIn: true, user };

export const useAuth = () => auth;
export const useUser = () => userState;
export const useClerk = () => clerk;
export const ClerkProvider = ({ children }: Children) => <>{children}</>;
export const Show = ({ when, children }: Children & { when: string }) => when === "signed-in" ? <>{children}</> : null;
export const SignInButton = ({ children }: Children) => <>{children}</>;
export const SignUpButton = SignInButton;
export const UserButton = () => <button type="button" aria-label="Open user menu" className="size-7 rounded-full bg-primary" />;
