# Dov'è la Jeep? · Guida Rapida per Federico & Alice (`v1.7.5`)

Web App (PWA) gratuita e leggerissima per condividere in tempo reale la posizione della vostra **Jeep Wrangler Sahara arancione** in centro storico tra **Federico (Android 120Hz)** e **Alice (iPhone)**.

Funziona al **100% gratis per sempre** usando **GitHub Pages** (per aprire l'app) e **Firebase Realtime Database — Piano Spark gratuito** (senza carta di credito e senza abbonamenti).

---

## Cosa c'è in questa cartella (struttura 100% piatta, pronta per GitHub Upload)

Tutti i file sono nella **stessa cartella radice senza sottocartelle**, così puoi selezionarli tutti insieme (`Ctrl+A`) e trascinarli direttamente su GitHub Web (*Add file → Upload files*) senza errori 404:

- `index.html`, `styles.css`, `app.js`, `jeep3d.js` — l'applicazione mobile `v1.7.5` (`wrangler-shell-v16`) ottimizzata con **mappa stradale ad alto contrasto** (`pitch: 40°`, senza blocchi palazzi 3D confusi), modello 3D della **Jeep Wrangler Sahara arancione** e **personaggi 3D**, icone SVG scolpite, menu a sezioni inset e transizioni spaziali fluide
- `wrangler-sahara.glb`, `compass-3d.glb`, `user-fede.glb`, `user-alice.glb` — modelli 3D dedicati inclusi in locale
- `maplibre-gl.js`, `maplibre-gl.css`, `three.min.js` — motori grafici WebGL inclusi in locale (zero chiavi API richieste, precache istantaneo offline)
- `manifest.webmanifest`, `sw.js`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `maskable-512.png`, `favicon-32.png`, `icon.svg` — installazione PWA nativa su Android e iPhone
- `database.rules.json` — regole di sicurezza pronte da incollare su Firebase

---

## Passo 1 · Creare il Database gratuito su Firebase (5 minuti, una sola volta)

1. Vai su [https://console.firebase.google.com/](https://console.firebase.google.com/) con il tuo account Google e clicca **Crea un progetto** (o *Aggiungi progetto*).
2. Dai un nome qualsiasi (es. `jeep-wrangler-casa`), disattiva pure Google Analytics (non serve) e conferma.
3. Nel menu a sinistra apri **Creazione (Build) → Realtime Database** e clicca **Crea database**.
4. Scegli la posizione **Belgio (`europe-west1`)**, lascia pure *Modalità di blocco* e clicca **Abilita**.
5. Nella schermata che si apre vedrai in alto un indirizzo simile a:
   `https://jeep-wrangler-casa-default-rtdb.europe-west1.firebasedatabase.app`
   **Copia questo URL**: ti servirà nell'app!
6. Clicca sulla scheda **Regole** (in alto nel Realtime Database), cancella tutto il testo presente, incolla il contenuto del file **`database.rules.json`** incluso in questa cartella e premi **Pubblica**.

> **Perché queste regole sono sicure e comode?**
> Nessuno può leggere l'elenco delle stanze (`/stanze` è bloccato). Solo chi conosce la vostra **Chiave Segreta di famiglia** (lunga almeno 12 caratteri, es. `jeep-wrangler-fede-alice-9x4k`) può leggere o salvare i parcheggi, senza bisogno di login complicati che bloccherebbero l'invio automatico dal Bluetooth!

---

## Passo 2 · Pubblicare l'App gratis su GitHub Pages (3 minuti)

1. Accedi a [https://github.com](https://github.com) e crea un nuovo repository (pulsante **New**), ad esempio chiamato `jeep-tracker` (impostalo **Public** per usare GitHub Pages gratis — tanto né l'URL Firebase né la chiave segreta sono scritti nel codice!).
2. Seleziona **tutti i file** della cartella (`Ctrl+A`) e trascinali direttamente nella radice del repository (`Add file → Upload files` → **Commit changes**). Non ci sono sottocartelle da ricreare!
3. Vai su **Settings** del repository → menu a sinistra **Pages**.
4. Sotto **Build and deployment → Branch**, seleziona **`main`** (cartella `/ (root)`) e clicca **Save**.
5. Dopo circa 60 secondi la vostra app sarà online all'indirizzo:
   `https://<tuo-username>.github.io/jeep-tracker/`

---

## Passo 3 · Collegare i telefoni di Federico e Alice (1 minuto)

### Sul telefono Android di Federico
1. Apri l'indirizzo GitHub Pages su **Chrome**.
2. Tocca il tondino **`⋯`** in alto a destra → **Collega Firebase**, incolla l'**URL Firebase** copiato al Passo 1, premi **Genera** per la chiave segreta (almeno 12 caratteri) e tocca **Collega Firebase**.
3. Tocca il menu di Chrome (**⋮** in alto a destra) → **Aggiungi a schermata Home** (o **Installa app**).
4. Dal menu **`⋯`** apri **Condividi con Alice** e tocca **Invia su WhatsApp / Condividi**!

### Sull'iPhone di Alice (Zero codici da copiare!)
1. Alice tocca il **link ricevuto su WhatsApp** e lo apre in **Safari**.
2. L'app si configura **da sola** con il database di famiglia e imposta già il profilo su **Alice** (il codice dopo `#cfg=` resta solo sul telefono e sparisce subito dalla barra indirizzi!).
3. In basso su Safari, Alice tocca il pulsante **Condividi** (quadrato con la freccia verso l'alto) → scorre in giù e tocca **Aggiungi alla schermata Home** → **Aggiungi**.
4. Sulla Home dell'iPhone comparirà l'icona della **Jeep Wrangler arancione**!

---

## Passo 4 · Salvataggio Automatico quando spegnete la Jeep (Bluetooth)

Non serve nemmeno tirare fuori il telefono dalla tasca o dalla borsa: appena spegnete il motore della Jeep e il Bluetooth dell'auto si scollega, il telefono salva il punto esatto!

> **Suggerimento d'oro**: aprite la scheda **Bluetooth Auto** direttamente dentro l'app! Troverete già pronti con il tasto **Copia** sia il vostro URL esatto sia il testo JSON personalizzato.

### A. Sull'iPhone di Alice (app nativa *Comandi Rapidi / Shortcuts*)
1. Apri l'app **Comandi Rapidi** su iPhone → tocca **Automazione** in basso → tocca **+** in alto a destra.
2. Scegli **Bluetooth**:
   - **Dispositivo**: seleziona il Bluetooth della Jeep (es. *Uconnect*).
   - Spunta **Si disconnette** (deseleziona *È connesso*).
   - Spunta **Esegui immediatamente** (così non chiede conferma a schermo spento!) e tocca **Avanti**.
3. Scegli **Nuova automazione vuota** e aggiungi queste **2 sole azioni**:
   - **Azione 1**: cerca **Ottieni posizione attuale** (tocca la freccina e imposta **Precisione: Massima**).
   - **Azione 2**: cerca **Ottieni contenuto di URL**:
     - Incolla l'**URL POST Firebase** copiato dalla scheda *Bluetooth Auto* dell'app.
     - Tocca la freccina per aprire le opzioni → **Metodo**: `POST`, **Corpo richiesta**: `JSON`.
     - Aggiungi queste righe nel corpo JSON:
       - `lat` *(Testo)* → seleziona la variabile **Posizione attuale** → nella scheda dettagli scegli **Latitudine** *(anche se l'iPhone in italiano scrive la virgola es. `44,4949`, l'app la converte da sola!)*.
       - `lng` *(Testo)* → seleziona **Posizione attuale** → scegli **Longitudine**.
       - `acc` *(Testo, opzionale ma consigliato)* → seleziona **Posizione attuale** → scegli **Precisione** (per disegnare sulla mappa il raggio reale `± X m`).
       - `by` *(Testo)* → scrivi `Alice`
       - `source` *(Testo)* → scrivi `bluetooth`
4. Tocca **Fine**. Fatto!

*(Alternativa rapidissima per l'Azione 2 su iPhone: invece di compilare riga per riga, imposta Corpo richiesta su **File** o **Testo**, aggiungi l'header `Content-Type` = `application/json` e incolla direttamente il blocco JSON copiato dall'app sostituendo Latitudine e Longitudine con le variabili di Posizione attuale).*

### B. Sull'Android di Federico (con l'app gratuita *MacroDroid*)
1. Installa **MacroDroid** dal Google Play Store (la versione gratuita include fino a 5 macro, a te ne basta 1 sola!) e concedi il permesso alla Posizione *"Consenti sempre"*.
2. Tocca **Aggiungi Macro**:
   - **Attivatori (blocco rosso)**: *Connettività → Evento Bluetooth → Dispositivo disconnesso* → seleziona il viva voce Bluetooth della Jeep.
   - **Azioni (blocco blu)**:
     1. *Posizione → Forza aggiornamento posizione* (**Alta precisione GPS** attiva, per avere il punto freschissimo appena scendi).
     2. *Azioni MacroDroid → Attendi prima dell'azione successiva* → `3 secondi` (dà il tempo al GPS di agganciare i satelliti).
     3. *Web / Connettività → Richiesta HTTP*:
        - **Metodo richiesta**: `POST`
        - **URL**: incolla l'URL copiato dalla scheda *Bluetooth Auto* dell'app.
        - Nella scheda **Corpo contenuto (Content Body)** scegli `application/json` e incolla il JSON copiato dall'app:
          ```json
          {
            "lat": "[last_loc_lat]",
            "lng": "[last_loc_long]",
            "acc": "[last_loc_accuracy_horizontal]",
            "by": "Federico",
            "source": "bluetooth",
            "ts": { ".sv": "timestamp" }
          }
          ```
3. Dai il nome `Parcheggio Jeep` alla macro e salva!

---

## Guida rapida ai controlli nativi Smartphone & Dual-3D

- **Mappa Stradale Nitida + Doppio Modello 3D (Zero blocchi palazzi confusi)**:
  - **Jeep Wrangler Sahara 3D**: proporzionata alla carreggiata, hardtop nero opaco, passaruota in tinta arancione, fari a terra notturni e 4 frecce d'emergenza.
  - **Icona Utente 3D Live con Cono Bussola**: freccia direzionale 3D ciano/titanio in movimento continuo (`watchPosition`) con cono magnetico che ruota dal vivo quando giri lo smartphone in mano, collegata alla Jeep da una traccia pedonale luminosa!
  - **Auto-allineamento Bluetooth**: anche quando il parcheggio arriva in background da Comandi Rapidi / MacroDroid col telefono in tasca, alla prima apertura l'app aggancia automaticamente la Jeep alla carreggiata (`Snap-to-Road`), ne calcola l'orientamento parallelo alla via e risolve l'indirizzo civico.
- **Controlli rapidi a una mano**:
  - **Pillola Pilota `Federico` / `Alice`** *(in alto a sinistra)*: scambia con un tocco il profilo attivo.
  - **Tondino `⋯`** *(in alto a destra)*: apre il pannello scorrevole col pollice con *Storico soste*, *Affina posizione*, *Tema Giorno/Notte ad alto contrasto*, *Suono chiusura Jeep*, *Condividi con Alice*, *Automazione Bluetooth* e *Collega Firebase*.
  - **Mirino 3D & Radar Bussola** *(a destra)*: alterna vista panoramica / primo piano 3D oppure apre il Radar AMOLED con punti cardinali `N/E/S/O` sempre dritti e nota del parcheggio in vista.
  - **Barra inferiore a portata di pollice**:
    - Tocca la **via a sinistra** per leggere o salvare **nota** e **promemoria orario** (*Lavaggio strade*, *ZTL*, *Disco orario*) con pulsante *Salva dettagli* sempre visibile sopra la tastiera.
    - **Tieni premuto `P` (`0,55s` Hold-to-Park)**: riempie l'anello luminoso con vibrazione aptica progressiva e salva il parcheggio evitando tocchi involontari, mostrando per 8 secondi la barra rapida **`Parcheggio salvato · [Annulla]`**.
    - **Affina posizione Lift & Drop**: trascina la mappa con una mano sotto il mirino centrale mentre la Jeep 3D si solleva e riatterra con rimbalzo elastico sulla via.
    - Tocca **`↗` arancione** per avviare subito il percorso a piedi su Apple Maps o Google Maps.
- **Pulizia automatica**: appena lo storico supera i 25 parcheggi, l'app conserva automaticamente gli ultimi 20 cancellando i più vecchi, così il database gratuito Firebase resta leggerissimo per anni.
