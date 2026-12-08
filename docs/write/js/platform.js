export function getPlatform() {
  const custom = window.PilogPlatform || {};
  return {
    isNative: !!custom.isNative,
    beforeBoot: typeof custom.beforeBoot === "function"
      ? custom.beforeBoot
      : async function () {},
    afterBoot: typeof custom.afterBoot === "function"
      ? custom.afterBoot
      : function () {},
    syncEditorInput: typeof custom.syncEditorInput === "function"
      ? custom.syncEditorInput
      : function () {
        const sec = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PilogSecure;
        if (sec && sec.syncEditorInput) {
          try { Promise.resolve(sec.syncEditorInput()).catch(function () {}); } catch (e) { /* older shell */ }
        }
      },
  };
}
