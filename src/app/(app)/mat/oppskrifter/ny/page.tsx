import type { Metadata } from "next";
import { NewRecipeForms } from "./forms";

export const metadata: Metadata = { title: "Ny oppskrift" };

export default function NewRecipePage() {
  return <NewRecipeForms />;
}
