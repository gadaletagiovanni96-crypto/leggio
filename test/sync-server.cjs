// Avvia il server con collezioni finte (per i test end-to-end di account e sincronizzazione)
const { app, useCollections } = require('../server.js');
const { fakeCollections } = require('./fake-mongo.cjs');
useCollections(fakeCollections());
app.listen(process.env.PORT || 3100, () => console.log('test server ready'));
