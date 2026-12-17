"use client";

import { ClerkProvider, Show, SignIn } from "@clerk/react";
import Link from "next/link";
import Sidebar from "@/components/dashboard/ui/Sidebar";

export default function Workspace({ children }) {
  const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!key || !process.env.NEXT_PUBLIC_BASE_URL) {
    return (
      <main className="grid min-h-dvh place-content-center gap-5 p-8 text-center">
        <h1 className="text-3xl">Workspace setup required</h1>
        <p>
          Configure Clerk and the Botly API in client/.env.local to continue.
        </p>
        <Link className="underline" href="/">
          Return to Botly
        </Link>
      </main>
    );
  }
  return (
    <ClerkProvider publishableKey={key} afterSignOutUrl="/">
      <Show when="signed-out">
        <main className="grid min-h-dvh place-items-center">
          <SignIn routing="hash" />
        </main>
      </Show>
      <Show when="signed-in">
        <div className="flex h-dvh overflow-hidden">
          <Sidebar />
          <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
        </div>
      </Show>
    </ClerkProvider>
  );
}
