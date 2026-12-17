import Link from "next/link";
import Script from "next/script";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Bot } from "lucide-react";
import axios from "axios";

export default function SignIn({ onSuccess }) {
  const [register, setRegister] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [clientId, setClientId] = useState();
  const googleButton = useRef(null);
  useEffect(() => {
    axios
      .get("/frontend-api/auth/config")
      .then(({ data }) => setClientId(data.googleClientId))
      .catch(() => setClientId(null));
  }, []);
  async function submit(method, body) {
    setError("");
    setPending(true);
    try {
      const { data } = await axios.post("/frontend-api/auth/" + method, body);
      onSuccess(data.user);
    } catch (e) {
      setError(
        e.response?.data?.message || "Couldn’t connect. Please try again.",
      );
    } finally {
      setPending(false);
    }
  }
  function setupGoogle() {
    const id = window.google?.accounts?.id;
    if (!id || !googleButton.current) return setClientId(null);
    id.initialize({
      client_id: clientId,
      callback: ({ credential }) => submit("google", { credential }),
    });
    id.renderButton(googleButton.current, {
      type: "standard",
      theme: "outline",
      size: "large",
      shape: "pill",
      text: "continue_with",
    });
  }
  function handleSubmit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    submit(register ? "register" : "login", values);
  }
  const field =
    "mt-2 mb-5 block w-full rounded-xl border border-zinc-300 bg-white px-4 py-3 text-base outline-violet-600";
  return (
    <main className="grid min-h-dvh place-items-center bg-[#f3f0ff] p-4 text-[#191928]">
      <section className="w-full max-w-[440px] rounded-3xl border border-zinc-900 bg-white p-6 shadow-[5px_6px_0_#191928] sm:p-10">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-xl font-bold"
        >
          <Bot />
          Botly
        </Link>
        <h1 className="mt-7 text-3xl tracking-tight">
          {register ? "Create your account" : "Welcome back"}
        </h1>
        <p className="mt-2 mb-6 text-sm text-zinc-600">
          {register
            ? "Set up your Botly workspace."
            : "Sign in to your Botly workspace."}
        </p>
        {clientId && (
          <>
            <Script
              src="https://accounts.google.com/gsi/client"
              onReady={setupGoogle}
              onError={() => setClientId(null)}
            />
            <div ref={googleButton} className="flex min-h-10 justify-center" />
            <div className="my-5 text-center text-xs text-zinc-500">
              or continue with email
            </div>
          </>
        )}
        <form
          key={String(register)}
          onSubmit={handleSubmit}
          className="text-sm"
        >
          <label>
            Email address
            <input
              className={field}
              type="email"
              name="email"
              autoComplete="email"
              required
              maxLength={254}
            />
          </label>
          <label>
            Password
            <input
              className={field}
              type="password"
              name="password"
              autoComplete={register ? "new-password" : "current-password"}
              required
              minLength={register ? 12 : 1}
              maxLength={128}
              placeholder={register ? "At least 12 characters" : ""}
            />
          </label>
          {error && (
            <p role="alert" className="mb-4 text-red-700">
              {error}
            </p>
          )}
          <button
            disabled={pending}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#191928] p-3.5 text-white hover:bg-violet-700 disabled:opacity-60"
          >
            {pending ? "Please wait…" : register ? "Create account" : "Sign in"}
            <ArrowRight size={17} />
          </button>
        </form>
        <p className="mt-6 text-center text-sm">
          {register ? "Already registered?" : "New to Botly?"}{" "}
          <button
            disabled={pending}
            className="cursor-pointer text-violet-700 underline"
            onClick={() => {
              setRegister(!register);
              setError("");
            }}
          >
            {register ? "Sign in" : "Create account"}
          </button>
        </p>
        {clientId === null && (
          <p className="mt-5 text-center text-xs text-zinc-500">
            Google sign-in is unavailable on this server.
          </p>
        )}
      </section>
    </main>
  );
}
