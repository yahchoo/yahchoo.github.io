// Pogl 빌드에는 광고가 없다
export function fillAds() {}
export function startNativeAds() {}
export function rewardedAvailable() { return false; }
export function prepareRewarded() { return Promise.reject(new Error()); }
export function watchRewarded() { return Promise.resolve(false); }
