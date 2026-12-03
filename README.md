# 🎸 Leggio

Leggio digitale per chitarra, pensato per **iPad** (anche in verticale) e per funzionare **senza internet**.

- **Importa** un brano da **PDF** (con testo o scansionato), da **foto** (anche non nitide, storte o con ombre) o incollando il testo.
- Riconosce gli accordi in notazione **anglosassone** (C D E…) e **italiana** (Do Re Mi…), con diesis, bemolle, minori (`m`, `-`), settime, `7+`, `maj7`, diminuiti (`dim`, `°`, `ø`), `sus`, `add`, bassi (`Sol7/Si`) ed estensioni (`E7(#9)`).
- Gestisce fogli con gli accordi **su più colonne**.
- **Cambio tonalità** con un tocco (grafia diesis/bemolle scelta in base alla tonalità), passaggio tra C D E e Do Re Mi (`Do7+` ↔ `Cmaj7`).
- **Modifica e aggiunta di accordi** direttamente sul leggio: tocca un accordo per cambiarlo/spostarlo/eliminarlo, tocca una lettera per aggiungerne uno. Oppure modifica il testo completo.
- **Librerie**: raccolte di brani (repertorio, scaletta, messa…) con ordine personalizzato e pulsanti *precedente/successivo*.
- **Leggio**: pulsante grande ▼ per scorrere di una schermata, scorrimento automatico con velocità regolabile, supporto a pedaliere Bluetooth (frecce / PagGiù / spazio), schermo sempre acceso, tema scuro.
- **Adatta allo schermo**: sceglie da solo dimensione del testo e numero di colonne per far stare il brano in una schermata; se il brano è corto lo dispone su 2–3 colonne.

## Account

Dall'icona 👤 si crea un account (email + password) o si accede. Con un account brani e librerie si ritrovano su tutti i dispositivi.

- L'account serve solo per sincronizzare: **senza account l'app funziona lo stesso**, con i brani salvati sul dispositivo.
- Serve la rete solo al momento dell'accesso. Dopo, l'accesso resta valido (1 anno) anche offline.
- I brani creati prima di accedere vengono aggiunti all'account. Se su un iPad ci sono brani di un altro account, l'app chiede se tenerli o toglierli.
- Le password sono salvate con hash `scrypt`; le sessioni sono token casuali (nel database solo il loro hash). Cambiando password si chiudono le sessioni sugli altri dispositivi. Ci sono limiti ai tentativi di accesso.

## Offline

È una PWA: dopo la prima apertura con rete, l'app, il motore OCR (Tesseract) e la lettura PDF (pdf.js) restano sull'iPad.
Su iPad: Safari → **Condividi → Aggiungi alla schermata Home**, poi apri *Leggio* dall'icona.

Tutti i dati (brani, librerie, tonalità, modifiche) stanno nel database locale del dispositivo (IndexedDB): scelta dei brani, cambio tonalità, modifica e import funzionano senza rete. Con un account le modifiche vengono **sincronizzate automaticamente** quando torna la connessione (vince la modifica più recente).

C'è anche **Impostazioni → Backup** per esportare/importare tutto in un file.

## Avvio in locale

```bash
npm install
npm start          # http://localhost:3000  (senza MONGODB_URI: niente account, tutto in locale)
npm test
```

## Deploy su Render

1. **Database** — su [MongoDB Atlas](https://www.mongodb.com/atlas) crea un cluster gratuito (M0), un utente del database e, in *Network Access*, consenti `0.0.0.0/0` (Render non ha IP fissi nel piano gratuito). Copia la stringa di connessione (`mongodb+srv://utente:password@…/`).
2. **Render** — *New → Blueprint*, collega il repository GitHub e scegli il branch `main`: Render legge `render.yaml` e crea il servizio.
3. Quando lo chiede, incolla la stringa di Atlas in `MONGODB_URI` e conferma. Al termine del deploy l'app è su `https://leggio-xxxx.onrender.com`.
4. Nei log deve comparire *"MongoDB connesso: account e sincronizzazione attivi."*

| Variabile     | Descrizione |
|---------------|-------------|
| `MONGODB_URI` | Stringa di connessione MongoDB. Se assente, l'app funziona senza account (tutto sul dispositivo). |
| `MONGODB_DB`  | Nome del database (default `leggio`). |

Nota sul piano gratuito di Render: dopo 15 minuti senza visite il server si "addormenta" e il primo accesso richiede ~1 minuto. L'app installata sull'iPad si apre comunque subito (è in cache) e sincronizza appena il server risponde.

Ogni push sul branch `main` rifà il deploy automaticamente.

## Struttura

```
server.js            Express: file statici, librerie per l'offline, account, API di sincronizzazione
public/sw.js         service worker (cache dell'app e del motore OCR)
public/js/chords.js  riconoscimento, trasposizione e formattazione accordi
public/js/song.js    formato ChordPro, "accordi sopra il testo", impaginazione da PDF/OCR (colonne)
public/js/imaging.js pre-elaborazione foto (illuminazione, rumore, rilevamento del foglio)
public/js/importer.js import PDF / foto / testo
public/js/render.js  disegno del brano (accordi allineati alle sillabe)
public/js/app.js     interfaccia
public/js/db.js      archivio locale (IndexedDB)
public/js/sync.js    account e sincronizzazione con il server
```
