"use client";

import { useState, useEffect } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Session } from "./session";
import SignIn from "./SignIn";
import Sidebar from "@/components/dashboard/ui/Sidebar";

export default function Workspace({ children }) {
  const [user, setUser] = useState();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    axios
      .get("/frontend-api/auth/session", { signal: controller.signal })
      .then(({ data }) => setUser(data.user))
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error.response?.status === 401) setUser(null);
        else setOffline(true);
      });
    const interceptor = axios.interceptors.response.use(undefined, (error) => {
      if (
        error.response?.status === 401 &&
        error.config?.url?.startsWith("/frontend-api/") &&
        !error.config.url.startsWith("/frontend-api/auth/")
      )
        setUser(null);
      return Promise.reject(error);
    });
    return () => {
      controller.abort();
      axios.interceptors.response.eject(interceptor);
    };
  }, []);
  async function signOut() {
    try {
      await axios.post("/frontend-api/auth/logout");
      window.google?.accounts?.id.disableAutoSelect();
      setUser(null);
      return true;
    } catch {
      toast.error("Couldn’t sign out. Please try again.");
      return false;
    }
  }
  if (offline)
    return (
      <main className="grid min-h-dvh place-content-center text-center gap-4">
        <p role="alert">Can’t reach the Botly server.</p>
        <button className="underline" onClick={() => window.location.reload()}>
          Retry
        </button>
      </main>
    );
  if (user === undefined)
    return (
      <main className="grid min-h-dvh place-items-center" role="status">
        Checking session…
      </main>
    );
  if (!user) return <SignIn onSuccess={setUser} />;
  return (
    <Session.Provider value={{ user, signOut }}>
      <div className="flex h-dvh overflow-hidden">
        <Sidebar />
        <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
      </div>
    </Session.Provider>
  );
}
