import { lazy, Suspense, useEffect } from "react";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { firebaseAnalyticsPromise } from "@/lib/firebase";

const AuthPage = lazy(() =>
  import("@/pages/AuthPage").then((m) => ({ default: m.AuthPage }))
);
const DashboardPage = lazy(() =>
  import("@/pages/DashboardPage").then((m) => ({ default: m.DashboardPage }))
);

function ScreenLoader({ label = "INITIALIZING LUNA AI" }: { label?: string }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#030712] hud-grid-bg">
      <div className="h-16 w-16 rounded-full border-2 border-cyan-400/60 border-t-cyan-200 animate-spin shadow-neon-cyan" />
      <p className="font-display text-xs tracking-[0.28em] text-cyan-300">
        {label}
      </p>
    </div>
  );
}

function LunaAppShell() {
  const { isAuthenticated, isLoading } = useAuth();

  useEffect(() => {
    void firebaseAnalyticsPromise;
  }, []);

  if (isLoading) {
    return <ScreenLoader />;
  }

  return (
    <Suspense fallback={<ScreenLoader label="LOADING NEURAL INTERFACE..." />}>
      {isAuthenticated ? <DashboardPage /> : <AuthPage />}
    </Suspense>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <LunaAppShell />
    </AuthProvider>
  );
}
