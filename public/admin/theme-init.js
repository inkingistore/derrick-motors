/* Runs before the admin stylesheet paints so the correct theme is applied on
   first load. The server preference is reconciled by admin.js after /me. */
(function () {
    var key = 'dm-admin-theme';
    var preference = 'system';
    try {
        var stored = window.localStorage.getItem(key);
        if (stored === 'light' || stored === 'dark' || stored === 'system') preference = stored;
    } catch (error) {
        /* Private browsing can block localStorage; system remains the default. */
    }

    var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    var resolved = preference === 'system'
        ? (media && media.matches ? 'dark' : 'light')
        : preference;

    var root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-theme-preference', preference);

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? '#111820' : '#F4F6F8');
})();
