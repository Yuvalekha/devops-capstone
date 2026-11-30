'use strict';
const { createApp, log, recordDeployment } = require('./app');
const PORT = process.env.PORT || 3000;
createApp().listen(PORT, '0.0.0.0', () => {
  const d = recordDeployment();
  log('info', `TaskFlow listening on port ${PORT}`, { build: d.build, commit: d.commit });
});
