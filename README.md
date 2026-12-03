# 3. skift

En privat app for det tredje skiftet hjemme: ukesmeny og oppskrifter, handleliste, oppgaver med
påminnelser, abonnementer, ønskeliste og «I dag»-oversikt. Den virker på mobilen og kan legges på Hjem-skjermen som en vanlig app.

Appen bygges i trinn. Denne veiledningen dekker det som trengs **nå**: innlogging, app-skallet og
oppskrifter med ukesmeny. Senere trinn legger til flere punkter nederst.

---

## Oppsett, steg for steg

Du trenger tre gratis kontoer: **Supabase** (databasen), **Google Cloud** (for «Logg inn med
Google») og **Vercel** (der appen kjører). Det tar rundt 30 minutter.

> Navn på knapper og menyer kan endre seg litt over tid. Finner du ikke noe nøyaktig slik det
> står, se etter noe som ligner, eller spør Claude.

### 1. Lag databasen i Supabase

1. Gå til <https://supabase.com>, logg inn og lag et nytt prosjekt (**New project**) som heter
   `Henhild`. Velg et passord til databasen (lagre det i passordbehandleren din), og velg
   regionen **Stockholm** (eller Frankfurt).
2. Vent til prosjektet er klart (et par minutter).
3. Åpne filen [`supabase/oppsett-komplett.sql`](supabase/oppsett-komplett.sql) her i GitHub og
   trykk på kopier-knappen (to firkanter) øverst til høyre over filen.
4. I Supabase: åpne **SQL Editor** i menyen til venstre, lim inn alt i det tomme feltet.
5. Finn seksjonen **HUSSTANDEN** (søk etter `forelder1`). Bytt ut `forelder1@gmail.com` og
   `forelder2@gmail.com` med deres to Google-adresser (små bokstaver), og navnene ved siden av.
   Bare disse to adressene får logge inn.
6. Trykk **Run**. Det skal stå «Success. No rows returned». Da er databasen klar, med 12
   basisoppskrifter.

### 2. Lag Google-innlogging

1. Gå til <https://console.cloud.google.com> og lag et nytt prosjekt (for eksempel `familie`).
2. Åpne **APIs & Services → OAuth consent screen** (kan også hete **Google Auth Platform**).
   Fyll inn appnavn «Familie» og e-postadressen din. Velg brukertype **External**.
   Legg til begge e-postadressene deres som **Test users**.
3. Åpne **Credentials → Create credentials → OAuth client ID**. Velg **Web application**.
4. Under **Authorized redirect URIs** limer du inn adressen Supabase viser deg i steg 3.2
   nedenfor. Den ser slik ut: `https://DITT-PROSJEKT.supabase.co/auth/v1/callback`
5. Trykk **Create**. Kopier **Client ID** og **Client secret**.

### 3. Koble Google til Supabase

1. I Supabase: **Authentication → Sign In / Providers → Google**.
2. Slå på Google, lim inn **Client ID** og **Client secret** fra steg 2, og lagre.
   Her ser du også «Callback URL». Det er den du limer inn i Google i steg 2.4.

### 4. Legg appen ut på Vercel

1. Gå til <https://vercel.com>, logg inn med GitHub og trykk **Add New → Project**.
2. Velg dette GitHub-prosjektet og trykk **Import**.
3. Åpne **Environment Variables** før du trykker Deploy, og legg inn disse tre. Verdiene finner du
   i Supabase under **Project Settings → API Keys** (og **Data API** for adressen):

   | Navn | Hvor du finner verdien |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | Prosjektadressen, `https://….supabase.co` |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Nøkkelen som starter med `sb_publishable_` |
   | `SUPABASE_SECRET_KEY` | Nøkkelen som starter med `sb_secret_`. Hemmelig, del den aldri. |

4. Trykk **Deploy**. Appen ligger på `https://3skift.vercel.app`.

### 5. Fortell Supabase hvor appen bor

1. I Supabase: **Authentication → URL Configuration**.
2. Sett **Site URL** til `https://3skift.vercel.app`.
3. Under **Redirect URLs**, legg til `https://3skift.vercel.app/auth/callback`.

### 6. Prøv appen

Åpne Vercel-adressen på telefonen, logg inn med Google, og legg appen på Hjem-skjermen
(veiledningen ligger under **Mer → Installer appen**).

### 7. La databasen oppdatere seg selv (én gang)

Da slipper du å lime inn SQL når appen får nye funksjoner.

1. I Supabase: trykk på profilbildet ditt øverst til høyre → **Account preferences** → **Access Tokens**
   → **Generate new token**. Kall den «3. skift GitHub» og kopier nøkkelen.
2. På GitHub: åpne prosjektet → **Settings** → **Secrets and variables** → **Actions**
   → **New repository secret**.
3. Navn: `SUPABASE_ACCESS_TOKEN`. Lim inn nøkkelen i feltet under, og trykk **Add secret**.

### 8. Slå på Claude i appen (valgfritt)

1. Gå til console.anthropic.com, lag en konto, kjøp litt kreditt (f.eks. 10 dollar) og la automatisk påfylling være av.
2. Under **API keys**: lag en nøkkel og kopier den.
3. I Vercel: prosjektet → **Settings** → **Environment Variables** → navn `ANTHROPIC_API_KEY`, lim inn nøkkelen, lagre.
4. Under **Deployments**: trykk på de tre prikkene ved siste versjon → **Redeploy**.
5. Sett en månedsgrense i appen under **Mer → Claude**.

---

## Til utvikling (teknisk)

- Next.js (App Router) + TypeScript + Tailwind, Supabase (Postgres, Auth, Realtime), PWA.
- Kopier `.env.example` til `.env.local`, så `npm install` og `npm run dev`.
- Databaseendringer ligger i `supabase/migrations/` og kjøres i rekkefølge. GitHub-jobben «Oppdater databasen»
  kjører nye filer automatisk ved push til main (krever hemmeligheten `SUPABASE_ACCESS_TOKEN`).
