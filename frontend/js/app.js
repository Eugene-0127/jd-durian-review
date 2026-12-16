// All view modules are registered before the first request.
let refreshTimer;
async function pollDashboard() {
    clearTimeout(refreshTimer);
    if (document.hidden)
        return;
    await refresh(false);
    clearTimeout(refreshTimer);
    if (!document.hidden)
        refreshTimer = setTimeout(pollDashboard, state && taskContext(state).active ? 1500 : 5000);
}
document.addEventListener('visibilitychange', () => {
    if (document.hidden)
        clearTimeout(refreshTimer);
    else
        pollDashboard();
});
pollDashboard();
