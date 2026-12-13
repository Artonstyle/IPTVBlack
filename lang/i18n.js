(function (root) {
  'use strict';
  var dictionaries = {};
  var current = 'de';
  root.IPTV_I18N = {
    register: function (locale, messages) { dictionaries[locale] = messages || {}; },
    setLocale: function (locale) { current = locale || 'de'; },
    getLocale: function () { return current; },
    t: function (key, fallback) {
      var dictionary = dictionaries[current] || {};
      return Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : (current !== "de" && Object.prototype.hasOwnProperty.call(dictionaries.en || {}, key) ? dictionaries.en[key] : (fallback == null ? key : fallback));
    }
  };
})(window);
