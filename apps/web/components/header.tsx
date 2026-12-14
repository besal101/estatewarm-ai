"use client";

import { useEffect, useState } from "react";
import { session, type Session } from "../lib/api";

export function Header() {
  const [user, setUser] = useState<Session | null>(null);
  useEffect(() => setUser(session.get()), []); // sessionStorage only exists in the browser

  return (
    <>
      <header>
        <strong>EstateSwarm AI</strong>
        {user && (
          <span>
            {user.displayName} ({user.role.toLowerCase()}){" "}
            <button
              onClick={() => {
                session.clear();
                window.location.href = "/";
              }}
            >
              Log out
            </button>
          </span>
        )}
      </header>
      <div className="demo-banner" role="note">
        Demo mode: all listings are fictional and every external provider (AI, maps, market data) is mocked. No real messages are sent.
      </div>
    </>
  );
}
