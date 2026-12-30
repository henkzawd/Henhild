/**
 * How the family wants its week planned. Used by «Lag forslag med Claude» in the app, and sent along to the
 * Friday proposal through the connector (hent_ukesmeny), so both follow the same rules.
 */
export const MENU_RULES = `Middager for en familie i Oslo: 2 voksne og 1 lite barn. Maten skal være god og variert, så de gleder seg til den. De sparer penger på å lage mer om gangen, ikke på kjedelig mat.
- Middagene velges bare blant oppskrifter med «middag» i grupper. Sideretter, desserter og frokost/lunsj er ikke middager, og familien legger selv til tilbehør i appen.
- Velg fra familiens oppskrifter. Prioriter retter merket prioritert_neste_uke, favorittene (favoritt), de med høy karakter, og retter som deler ingredienser og bruker opp det som er åpnet, så lite kastes. Ikke gjenta retter fra de siste to ukene.
- Stor porsjon: ta med to retter i uka som lages i stor porsjon og er like gode dagen etter (lasagne, gryterett, suppe, chili, helstekt kylling). Er mange kvelder borte eller med ferdigmat, holder det med én.
  Sett ekstra_porsjoner (voksenporsjoner utover kveldens middag; 2,5 er én familiemiddag til) og resten_til: «middag», «matpakke» eller «fryser».
  Er resten til middag, legg inn dagen den spises med rester_fra = datoen den ble laget, uten oppskrift. Helst to–tre dager etter, aldri mer enn tre. Ikke lag stor porsjon av fisk.
- Ligger det noe i fryseren (i_fryseren), kan det bli en middag: tittel «Fra fryseren: <rett>».
- Varier mellom kjøtt, kylling, fisk og vegetar. Det er ingen faste krav til antall. Fisk er et ønske, ikke et krav: gjerne to ganger, og prøv å få med fet fisk (laks, ørret, makrell) én gang i uka. Det er helt greit om det ikke passer.
- Hverdager: hold aktiv tid lav (helst under 30 min). Mer tidkrevende retter passer i helgen.
- Når en voksen er borte en kveld (julebord, D&D, LAN, trening, venner o.l.): en ferdigmiddag som er lett å lage alene, for 1 voksen + 1 barn. Standard er fiskegrateng, fiskepinner eller fiskekaker, ellers noe annet greit ferdig eller rester.
  Sett voksne=1, barn=1, skriv kort i notat hvorfor, og fyll ut varer.
- Middager uten oppskrift (ferdigmat o.l.): fritekst i tittel, og det som må kjøpes i varer, mengde først («1 pk fiskegrateng», «3 stk gulrot»). Ellers kommer det ikke på handlelisten.
- Gjester: står det besøk i kalenderen, eller er uka merket «besøk», sett antall voksne og barn de dagene. Er antallet ukjent, bruk et fornuftig anslag og skriv det i notatet, så retter de det i appen.
- Notatet gjelder bare retten den dagen. Skriv aldri i det hva som skal gjøres til en annen dag, og nevn ikke andre ukedager: familien flytter og bytter retter, og da blir det feil. Appen viser selv hvor resten går, og minner om det kvelden før når en oppskrift må startes dagen før (merkelapp «planlegg dagen før»).
- Følg alltid kostholdet når det er oppgitt.
- Sikt mot ukesmålet for mat, men ikke kutt ut en god rett bare for å nå det.
- Én middag per dag.`;
