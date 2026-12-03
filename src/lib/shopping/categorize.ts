/** Guesses the store section for a grocery item from its name. Falls back to "annet". */
const RULES: [string, string[]][] = [
  ["baby", ["bleie", "våtserviett", "grøt til barn", "smoothie barn", "morsmelk", "barnemat"]],
  ["husholdning", ["toalettpapir", "dopapir", "tørkerull", "oppvask", "vaskemiddel", "såpe", "zalo", "søppelpose", "folie", "bakepapir", "tannkrem", "sjampo"]],
  ["frys", ["frossen", "frosne", "fryst", " is ", "iskrem", "pommes"]],
  ["drikke", ["juice", "brus", "mineralvann", "kaffe", " te ", "saft", "øl", "vin"]],
  ["meieri", ["melk", "fløte", "rømme", "yoghurt", "ost", "smør", "egg", "crème fraîche", "kesam", "cottage", "skyr", "remulade", "margarin"]],
  ["kjott-fisk", ["kylling", "kjøttdeig", "kjøtt", "svin", "biff", "kalkun", "laks", "torsk", "sei", "hyse", "ørret", "fisk", "reker", "skinke", "bacon", "pølse", "salami", "leverpostei", "makrell", "tofu"]],
  ["brod", ["brød", "rundstykke", "lefse", "tortilla", "knekkebrød", "bagett", "baguette", "pitabrød", "boller"]],
  ["frukt-gront", ["eple", "banan", "appelsin", "sitron", "lime", "pære", "druer", "bær", "avokado", "tomat", "agurk", "salat", "spinat", "løk", "hvitløk", "gulrot", "potet", "brokkoli", "blomkål", "paprika", "squash", "søtpotet", "kål", "purre", "sopp", "koriander", "persille", "dill", "basilikum", "rosmarin", "ingefær", "chili", "mais", "erter", "selleri", "melon", "mango", "kiwi"]],
  ["torrvarer", ["ris", "pasta", "spaghetti", "nudler", "mel", "sukker", "havregryn", "müsli", "linser", "bønner", "kikerter", "hermetikk", "boks", "kokosmelk", "buljong", "krydder", "karri", "salt", "pepper", "olje", "eddik", "soyasaus", "ketchup", "sennep", "nøtter", "cashew", "mandler", "honning", "syltetøy", "tacokrydder", "oliven"]],
];

export function categorize(name: string): string {
  const n = ` ${name.toLowerCase()} `;
  // The longest matching keyword wins, so "kokosmelk" beats "melk" and "frosne erter" beats "erter".
  let best = { slug: "annet", length: 0 };
  for (const [slug, words] of RULES) {
    for (const w of words) {
      if (w.length > best.length && n.includes(w)) best = { slug, length: w.length };
    }
  }
  return best.slug;
}
