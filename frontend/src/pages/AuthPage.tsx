import React, { Suspense, useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, Cpu, Lock, Mail, Moon, ShieldCheck, Sun, User } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { useTheme } from "@/hooks/useTheme";
import { extractApiErrorMessage } from "@/services/api";
import { cn } from "@/lib/utils";
import type { LanguageCode } from "@/types/index";

const LazyJarvisOrb = React.lazy(() =>
  import("@/components/three/JarvisOrb").then((m) => ({ default: m.JarvisOrb }))
);

export const AuthPage: React.FC = () => {
  const { login, loginWithGoogle, register } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [preferredLanguage, setPreferredLanguage] = useState<LanguageCode>("en");
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleGoogleLogin = async () => {
    setError(null);
    setSuccessMessage(null);
    setGoogleSubmitting(true);
    try {
      await loginWithGoogle();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || "";
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        setError("Google Sign-In was cancelled before completion.");
      } else if (code === "auth/popup-blocked") {
        setError("Pop-up blocked by browser. Allow pop-ups for localhost and try again.");
      } else if (
        code === "auth/configuration-not-found" ||
        code === "auth/operation-not-allowed"
      ) {
        setError(
          "Google Sign-In is not enabled yet in Firebase Console (Project 'chatbot-cb242' → Authentication → Sign-in method → Enable Google). You can also sign in with email & password below."
        );
      } else if (code === "auth/unauthorized-domain") {
        setError(
          "Add 'localhost' to Authorized Domains in Firebase Authentication settings."
        );
      } else {
        setError(
          extractApiErrorMessage(
            err,
            "Google authentication failed. Check Firebase Authentication settings."
          )
        );
      }
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);
    setSubmitting(true);
    try {
      if (mode === "login") {
        await login(email.trim(), password);
      } else {
        const createdUser = await register({
          full_name: fullName.trim(),
          email: email.trim(),
          password,
          preferred_language: preferredLanguage,
        });
        setPassword("");
        setFullName("");
        setEmail(createdUser.email);
        setMode("login");
        setSuccessMessage(
          "Account created successfully! Please sign in with your email and password."
        );
      }
    } catch (err: unknown) {
      setError(
        extractApiErrorMessage(
          err,
          "Authentication failed. Verify your credentials and backend status."
        )
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-hidden hud-grid-bg flex items-center justify-center p-4 sm:p-8">
      <button
        type="button"
        onClick={toggleTheme}
        aria-label="Toggle color theme"
        title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
        className="fixed right-4 top-4 z-20 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 dark:border-cyan-500/30 bg-white/80 dark:bg-slate-950/75 text-slate-700 dark:text-cyan-300 backdrop-blur-md transition-colors hover:bg-sky-50 dark:hover:bg-cyan-500/15"
      >
        {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      </button>
      {/* Ambient Glow Blobs */}
      <div className="pointer-events-none fixed -top-32 -left-32 h-96 w-96 rounded-full bg-cyan-500/15 blur-3xl" />
      <div className="pointer-events-none fixed -bottom-32 -right-32 h-96 w-96 rounded-full bg-sky-600/15 blur-3xl" />

      <div className="relative z-10 grid w-full max-w-5xl grid-cols-1 overflow-hidden rounded-3xl hud-glass-bright lg:grid-cols-12">
        {/* Left Futuristic 3D Showcase */}
        <div className="relative flex flex-col justify-between border-b border-cyan-500/20 p-6 sm:p-8 lg:col-span-6 lg:border-b-0 lg:border-r">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/50 bg-cyan-500/15 shadow-neon-cyan">
                <Cpu className="h-5 w-5 text-cyan-300" />
              </div>
              <span className="font-display text-sm font-bold tracking-[0.22em] text-cyan-200 hud-text-glow">
                LUNA AI
              </span>
            </div>
            <Badge variant="cyan">MARK LXXXV</Badge>
          </div>

          <div className="relative my-4 h-64 sm:h-72 w-full">
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center">
                  <div className="h-32 w-32 rounded-full border-2 border-cyan-400/50 bg-cyan-500/10 shadow-neon-cyan animate-pulse" />
                </div>
              }
            >
              <LazyJarvisOrb
                state={submitting ? "thinking" : "idle"}
                audioLevel={0}
                className="h-full w-full"
              />
            </Suspense>
          </div>

          <div className="space-y-2">
            <h2 className="font-display text-xl font-bold tracking-wide text-slate-100">
              Personal Neural Assistant
            </h2>
            <p className="text-xs leading-relaxed text-slate-400">
              Real-time Gemini intelligence, interactive 3D holographic telemetry,
              bilingual English & தமிழ் voice control, and encrypted Firebase Firestore memory.
            </p>
            <div className="flex flex-wrap gap-2 pt-2">
              <Badge variant="blue">JWT + Bcrypt</Badge>
              <Badge variant="cyan">3D Hologram</Badge>
              <Badge variant="emerald">Voice & Docs</Badge>
            </div>
          </div>
        </div>

        {/* Right Auth Panel */}
        <div className="flex flex-col justify-center p-6 sm:p-10 lg:col-span-6">
          <div className="mb-6 flex rounded-xl border border-sky-500/25 bg-slate-950/70 p-1">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
                setSuccessMessage(null);
              }}
              className={cn(
                "flex-1 rounded-lg py-2 font-hud text-sm font-semibold uppercase tracking-wider transition-all",
                mode === "login"
                  ? "bg-gradient-to-r from-cyan-500/25 to-sky-500/25 text-cyan-200 border border-cyan-400/40"
                  : "text-slate-400 hover:text-slate-200"
              )}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError(null);
                setSuccessMessage(null);
              }}
              className={cn(
                "flex-1 rounded-lg py-2 font-hud text-sm font-semibold uppercase tracking-wider transition-all",
                mode === "register"
                  ? "bg-gradient-to-r from-cyan-500/25 to-sky-500/25 text-cyan-200 border border-cyan-400/40"
                  : "text-slate-400 hover:text-slate-200"
              )}
            >
              Create Account
            </button>
          </div>

          <motion.form
            key={mode}
            initial={{ opacity: 0, x: 8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.2 }}
            onSubmit={(e) => void handleSubmit(e)}
            className="space-y-4"
          >
            {mode === "register" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">
                  Operator Name
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <Input
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Tony Stark"
                    required
                    minLength={2}
                    className="pl-9"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">
                Email Address
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="operator@stark.ai"
                  required
                  className="pl-9"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">
                Access Passphrase
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  minLength={6}
                  className="pl-9"
                />
              </div>
            </div>

            {mode === "register" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">
                  Primary Language
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { code: "en", label: "English" },
                      { code: "ta", label: "தமிழ் (Tamil)" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => setPreferredLanguage(item.code)}
                      className={cn(
                        "rounded-lg border px-3 py-2 text-xs font-medium transition-all",
                        preferredLanguage === item.code
                          ? "border-cyan-400 bg-cyan-500/15 text-cyan-200"
                          : "border-sky-500/20 bg-slate-950/60 text-slate-400"
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {successMessage && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                {successMessage}
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200 space-y-2">
                <p>{error}</p>
                {mode === "register" &&
                  error.toLowerCase().includes("already exists") && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode("login");
                        setError(null);
                        setSuccessMessage(
                          "Account already registered. Sign in below with your email and password."
                        );
                      }}
                      className="font-semibold text-cyan-300 underline hover:text-cyan-200"
                    >
                      Switch to Sign In with this email →
                    </button>
                  )}
              </div>
            )}

            <Button
              type="submit"
              size="lg"
              disabled={submitting || googleSubmitting}
              className="w-full font-hud tracking-wider uppercase"
            >
              {submitting
                ? "Authenticating..."
                : mode === "login"
                ? "Sign In to LUNA"
                : "Create Account"}
              <ArrowRight className="h-4 w-4" />
            </Button>

            {mode === "login" && (
              <>
                <div className="relative flex items-center py-1">
                  <div className="flex-grow border-t border-cyan-500/20" />
                  <span className="mx-3 shrink font-mono text-[10px] uppercase tracking-widest text-slate-400">
                    or
                  </span>
                  <div className="flex-grow border-t border-cyan-500/20" />
                </div>

                <Button
                  type="button"
                  variant="hud"
                  size="lg"
                  disabled={submitting || googleSubmitting}
                  onClick={() => void handleGoogleLogin()}
                  className="w-full font-hud tracking-wider uppercase"
                >
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M12 10.2v3.9h5.4c-.2 1.3-1.6 3.9-5.4 3.9-3.2 0-5.9-2.7-5.9-6s2.7-6 5.9-6c1.8 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.5 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.8 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z"
                    />
                  </svg>
                  {googleSubmitting ? "Connecting Google..." : "Continue with Google (Gmail)"}
                </Button>
              </>
            )}

            <div className="flex items-center justify-center gap-1.5 pt-2 text-[11px] text-slate-400">
              <ShieldCheck className="h-3.5 w-3.5 text-cyan-400" />
              <span>Protected with bcrypt hashing & signed JWT sessions</span>
            </div>
          </motion.form>
        </div>
      </div>
    </div>
  );
};
