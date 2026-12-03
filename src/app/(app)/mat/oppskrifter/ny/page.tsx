import type { Metadata } from "next";
import { hasAnthropicKey } from "@/lib/ai/config";
import { NewRecipeForms } from "./forms";

export const metadata: Metadata = { title: "Ny oppskrift" };
// Reading a photo with Claude can take up to a minute.
export const maxDuration = 300;

export default function NewRecipePage() {
  return <NewRecipeForms ai={hasAnthropicKey()} />;
}
