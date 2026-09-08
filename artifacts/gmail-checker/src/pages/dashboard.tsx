import React from "react";
import { Link } from "wouter";
import { RequireAuth, useAuth } from "@/lib/authContext";
import { GmailPaySave } from "@/components/gmailPay/GmailPaySave";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

function DashboardInner() {
  const { user, logout } = useAuth();

  return (
    <div className="min-h-screen bg-background">
      <div className="border-b border-border/60 bg-card/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold">Gmail Pay Save</h1>
          <p className="text-xs text-muted-foreground">
            Namaste, <span className="text-foreground font-medium">{user?.name}</span> — Telegram login karke START dabao
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">@{user?.username}</Badge>
          {user?.role === "admin" ? (
            <Link href="/admin">
              <Button variant="secondary" size="sm">
                Admin Panel
              </Button>
            </Link>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => void logout()}>
            Logout
          </Button>
        </div>
      </div>
      <GmailPaySave />
    </div>
  );
}

export default function DashboardPage() {
  return (
    <RequireAuth>
      <DashboardInner />
    </RequireAuth>
  );
}
