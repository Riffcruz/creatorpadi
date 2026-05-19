import "./globals.css";

export const metadata = {
  title: "Creator Prompter Studio",
  description: "A smart teleprompter with RealtimeSTT voice following"
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
        <script src="/fallback-controls.js" />
      </body>
    </html>
  );
}
