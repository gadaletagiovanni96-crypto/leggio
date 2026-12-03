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

## Offline

È una PWA: dopo la prima apertura con rete, l'app, il motore OCR (Tesseract) e la lettura PDF (pdf.js) restano sull'iPad.
Su iPad: Safari → **Condividi → Aggiungi alla schermata Home**, poi apri *Leggio* dall'icona.

Tutti i dati (brani, librerie, tonalità, modifiche) stanno nel database locale del dispositivo (IndexedDB): scelta dei brani, cambio tonalità, modifica e import funzionano senza rete. Se il server ha MongoDB configurato, le modifiche vengono **sincronizzate automaticamente** quando torna la connessione (vince la modifica più recente).

C'è anche **Impostazioni → Backup** per esportare/importare tutto in un file.

## Avvio in locale

```bash
npm install
npm start          # http://localhost:3000
npm test           # test di accordi, trasposizione, impaginazione
```

## Deploy su Render

Il file `render.yaml` definisce un *Web Service* Node (`npm ci`, `npm start`). Variabili d'ambiente facoltative:

| Variabile     | Descrizione |
|---------------|-------------|
| `MONGODB_URI` | Stringa di connessione MongoDB (es. Atlas). Se assente, i brani restano solo sui dispositivi. |
| `MONGODB_DB`  | Nome del database (default `leggio`). |
| `SYNC_TOKEN`  | Se impostato, i dispositivi devono inserire questo codice in *Impostazioni* per sincronizzare. Consigliato, dato che l'app non ha account utente. |

## Struttura

```
server.js            Express: file statici, librerie per l'offline, API di sincronizzazione
public/sw.js         service worker (cache dell'app e del motore OCR)
public/js/chords.js  riconoscimento, trasposizione e formattazione accordi
public/js/song.js    formato ChordPro, "accordi sopra il testo", impaginazione da PDF/OCR (colonne)
public/js/imaging.js pre-elaborazione foto (illuminazione, rumore, rilevamento del foglio)
public/js/importer.js import PDF / foto / testo
public/js/render.js  disegno del brano (accordi allineati alle sillabe)
public/js/app.js     interfaccia
public/js/db.js      archivio locale (IndexedDB)
public/js/sync.js    sincronizzazione con il server
```
