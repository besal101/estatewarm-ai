import "@fontsource-variable/plus-jakarta-sans/index.css";
import type { ReactNode } from "react";
import { Header } from "../components/header";
import "./globals.css";
import "./workspace.css";
import "./voice.css";

export const metadata = { title: "EstateSwarm AI" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Header />
        <main>{children}</main>
      </body>
    </html>
  );
}
