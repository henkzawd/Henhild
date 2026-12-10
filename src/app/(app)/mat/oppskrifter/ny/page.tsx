import type { Metadata } from "next";
import { NewRecipeForms } from "./forms";

export const metadata: Metadata = { title: "Ny oppskrift" };
// Reading a recipe blog with Claude can take a while.
export const maxDuration = 120;

export default function NewRecipePage() {
  return <NewRecipeForms />;
}
