// Avvia il server con collezioni finte (per i test di sincronizzazione end-to-end)
const { app, useCollections } = require('../server.js');
const { FakeCollection } = require('./fake-mongo.cjs');
useCollections({ songs: new FakeCollection(), libraries: new FakeCollection() });
app.listen(process.env.PORT || 3100, () => console.log('test server ready'));
