'use strict';
let botEnabled = true;
module.exports = {
  isEnabled:  () => botEnabled,
  setEnabled: (val) => { botEnabled = !!val; },
};
