import type { Metadata } from "next";
import Script from "next/script";
import { I18nProvider } from "./i18n";
import "./design-tokens.css";
import "./globals.css";
import "./v3.css";
import "./cult.css";
import "./brand.css";
import "./focus.css";
import "./vi.css";
import "./settings.css";
import "./finder.css";
import "./mixpanel-theme.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://veynod.com"),
  title: "Veynod Console",
  description:
    "Set the project diagram and watch the agent loop build it: a human-in-the-loop blackboard for multi-agent teams.",
  icons: {
    icon: [
      { url: "/favicon.svg?v=20261206", type: "image/svg+xml", sizes: "any" },
      { url: "/favicon.ico?v=20261206", sizes: "48x48" },
    ],
    shortcut: "/favicon.ico?v=20261206",
    apple: "/apple-touch-icon.png?v=20261206",
  },
  // The console is a customer surface. Public docs override this.
  robots: { index: false, follow: false },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var p=window.location.pathname;if(p==='/dashboard'||p==='/dashboard/'){var s=localStorage.getItem('agentgraph.session_token')||sessionStorage.getItem('agentgraph.admin_token')||localStorage.getItem('agentgraph.admin_token');if(!s){window.location.replace('/dashboard/login/');return;}}function r(){try{var k='veynod.chunk_reload',n=Date.now(),t=Number(sessionStorage.getItem(k)||0);if(n-t>30000){sessionStorage.setItem(k,String(n));window.location.reload();}}catch(e){}}window.addEventListener('error',function(e){var el=e&&e.target;if(el&&(el.tagName==='SCRIPT'||el.tagName==='LINK')){var u=el.src||el.href||'';if(u.indexOf('/_next/static/')!==-1)r();}},true);window.addEventListener('unhandledrejection',function(e){var m=String((e&&e.reason&&(e.reason.message||e.reason))||'');if(m.indexOf('ChunkLoadError')!==-1||m.indexOf('Loading chunk')!==-1)r();});}catch(e){}})();`,
          }}
        />
      </head>
      <body>
        <I18nProvider>{children}</I18nProvider>
        <Script id="veynod-async-fonts" strategy="lazyOnload">
          {`(function(){try{var l=document.createElement('link');l.rel='stylesheet';l.href='https://fonts.googleapis.com/css2?family=Inter:wght@400..700&family=Geist+Mono:wght@400;500&family=Poppins:wght@700&display=swap';document.head.appendChild(l);}catch(e){}})();`}
        </Script>
      </body>
    </html>
  );
}
