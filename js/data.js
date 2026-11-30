// Empty UI state until data arrives from the backend.
const PANDAWIND_DATA = {
    config: {currency: 'VND', activeProduct: 'All', theme: 'dark'},
    products: [], templates: {applications: [], campaigns: [], ads: [], pages: []},
    tactics: [], packages: [],
    creatives: {items: [], summary: {totalCreatives: 0, totalCampaigns: 0, successfulCampaigns: 0, failedCampaigns: 0, approvalRate: '—'}},
    administration: {adAccounts: [], auditLogs: []}, notifications: []
};
window.PANDAWIND_DATA = PANDAWIND_DATA;
