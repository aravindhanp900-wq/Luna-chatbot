import React, { useEffect, useState } from "react";
import { LogOut, ShieldCheck, User, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { extractApiErrorMessage } from "@/services/api";
import { cn } from "@/lib/utils";
import type { LanguageCode, UserProfile } from "@/types/index";

interface ProfileModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: UserProfile;
  onSave: (payload: {
    full_name?: string;
    preferred_language?: LanguageCode;
    voice_enabled?: boolean;
  }) => Promise<UserProfile>;
  onLogout: () => Promise<void>;
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  open,
  onOpenChange,
  user,
  onSave,
  onLogout,
}) => {
  const [fullName, setFullName] = useState(user.full_name);
  const [preferredLanguage, setPreferredLanguage] = useState<LanguageCode>(
    user.preferred_language
  );
  const [voiceEnabled, setVoiceEnabled] = useState(user.voice_enabled);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    setFullName(user.full_name);
    setPreferredLanguage(user.preferred_language);
    setVoiceEnabled(user.voice_enabled);
    setMessage(null);
  }, [user, open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      await onSave({
        full_name: fullName.trim(),
        preferred_language: preferredLanguage,
        voice_enabled: voiceEnabled,
      });
      setMessage("Profile telemetry updated.");
    } catch (err: unknown) {
      setMessage(extractApiErrorMessage(err, "Failed to update profile."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <User className="h-5 w-5 text-cyan-300" />
            Operator Profile
          </DialogTitle>
          <DialogDescription>
            Manage your LUNA authorization, default language, and voice preferences.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="rounded-xl border border-cyan-500/20 bg-slate-950/70 p-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {user.avatar_url ? (
                <img
                  src={user.avatar_url}
                  alt={user.full_name}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 shrink-0 rounded-full border border-cyan-400/40 object-cover"
                />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-cyan-400/40 bg-cyan-500/15 text-cyan-300">
                  <User className="h-4 w-4" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-xs font-mono text-slate-400">
                  {user.auth_provider === "google" ? "GOOGLE VERIFIED IDENTITY" : "VERIFIED IDENTITY"}
                </p>
                <p className="truncate text-sm font-medium text-cyan-200">{user.email}</p>
              </div>
            </div>
            <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-400" />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-300">
              Full Name
            </label>
            <Input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              minLength={2}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-300">
              Preferred Language
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { code: "en", label: "English" },
                  { code: "ta", label: "தமிழ் (Tamil)" },
                ] as const
              ).map((lang) => (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => setPreferredLanguage(lang.code)}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-xs font-medium transition-all",
                    preferredLanguage === lang.code
                      ? "border-cyan-400 bg-cyan-500/15 text-cyan-200 shadow-neon-cyan"
                      : "border-sky-500/20 bg-slate-950/50 text-slate-400 hover:border-sky-400/40"
                  )}
                >
                  {lang.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-sky-500/20 bg-slate-950/60 px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <Volume2 className="h-4 w-4 text-cyan-300" />
              <span className="text-xs text-slate-200">
                Auto-speak AI responses
              </span>
            </div>
            <button
              type="button"
              onClick={() => setVoiceEnabled((v) => !v)}
              className={cn(
                "h-6 w-11 rounded-full transition-colors p-0.5",
                voiceEnabled ? "bg-cyan-500" : "bg-slate-700"
              )}
              aria-label="Toggle voice output"
            >
              <span
                className={cn(
                  "block h-5 w-5 rounded-full bg-slate-950 transition-transform",
                  voiceEnabled ? "translate-x-5" : "translate-x-0"
                )}
              />
            </button>
          </div>

          {message && (
            <p className="text-xs font-mono text-cyan-300">{message}</p>
          )}

          <div className="flex items-center justify-between pt-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void onLogout()}
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out / Switch Account
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving..." : "Save Preferences"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
