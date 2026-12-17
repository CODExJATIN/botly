import "../index.css";
import { Toaster } from "sonner";

export const metadata = {
  title: "Botly | AI chatbots for your website",
  description:
    "Build a support bot with your own content, test conversations and embed it on your website.",
};

export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Toaster position="bottom-center" />
      </body>
    </html>
  );
}
