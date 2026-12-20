import { ADMOB_TEST_DEVICES, INTERSTITIAL_FREE_LEVELS, INTERSTITIAL_EVERY, INTERSTITIAL_GAP_MS } from '../config.js';
import { AdMob, BannerAdSize, BannerAdPosition, RewardAdPluginEvents } from '@capacitor-community/admob';

class AdManager {
  constructor() {
    this.isInitialized = false;
    this.levelCount = 0;
    this.lastInterstitialAt = 0;
    this.bannerId = 'ca-app-pub-4689051548603672/4057260421';
    this.interstitialId = 'ca-app-pub-4689051548603672/3714158845';
    this.rewardedId = 'ca-app-pub-4689051548603672/5425328787';
    this.appOpenId = 'ca-app-pub-4689051548603672/1444744804';
    this.canRequestAds = true;       // false only where consent is required and the player has not given it
    this.privacyOptions = false;     // true where Google requires an "ad / privacy settings" entry the player can reopen
  }

  /**
   * Google's consent form (UMP): asks players in the EEA / UK (and wherever else the law needs it) before any ad is requested.
   * It never blocks the game: if anything goes wrong we carry on and the SDK itself serves only what the consent state allows.
   */
  async gatherConsent() {
    try {
      let info = await AdMob.requestConsentInfo({ debugGeography: undefined, testDeviceIdentifiers: ADMOB_TEST_DEVICES, tagForUnderAgeOfConsent: false });
      if (info && info.isConsentFormAvailable && info.status === 'REQUIRED') info = await AdMob.showConsentForm();
      if (info) {
        this.canRequestAds = typeof info.canRequestAds === 'boolean' ? info.canRequestAds : info.status !== 'REQUIRED';
        this.privacyOptions = info.privacyOptionsRequirementStatus === 'REQUIRED';
      }
    } catch (e) { /* web browser, or consent info unavailable: carry on */ }
  }

  /** True where the player must be able to change their ad choices (shown as "Ad settings" in Settings). */
  privacyOptionsRequired() { return this.privacyOptions; }

  /** Reopens Google's privacy-choices form. */
  async showPrivacyOptions() {
    try {
      if (typeof AdMob.showPrivacyOptionsForm === 'function') await AdMob.showPrivacyOptionsForm();
      else await AdMob.showConsentForm();
      const info = await AdMob.requestConsentInfo({ testDeviceIdentifiers: ADMOB_TEST_DEVICES, tagForUnderAgeOfConsent: false });
      if (info && typeof info.canRequestAds === 'boolean') this.canRequestAds = info.canRequestAds;
    } catch (e) { /* ignore */ }
  }

  async init() {
    if (this.isInitialized) return;
    await this.gatherConsent(); // before the first ad is requested
    if (!this.canRequestAds) return; // consent is required here and was not given: no ads (the game itself still works)
    try {
      await AdMob.initialize({
        initializeForTesting: false,
        // Your own phones: Google advertising ID(s) go in ADMOB_TEST_DEVICES (src/config.js) so you only ever see test ads there.
        testingDevices: ADMOB_TEST_DEVICES,
      });
      this.isInitialized = true;
      await this.showBanner();
      await this.prepareInterstitial();
      await this.prepareRewarded();
    } catch (e) {
      // Web browser par chalta hai toh silently ignore karein
    }
  }

  async showBanner() {
    if (!this.isInitialized) return;
    try {
      await AdMob.showBanner({
        adId: this.bannerId,
        adSize: BannerAdSize.ADAPTIVE_BANNER,
        position: BannerAdPosition.BOTTOM_CENTER,
        margin: 0,
        isTesting: false,
      });
    } catch (e) {}
  }

  async prepareInterstitial() {
    if (!this.isInitialized) return;
    try {
      await AdMob.prepareInterstitial({
        adId: this.interstitialId,
        isTesting: false,
      });
    } catch (e) {}
  }

  async onLevelComplete() {
    this.levelCount++;
    // Calm pacing: no ads in the first levels, then one every INTERSTITIAL_EVERY levels, never closer than INTERSTITIAL_GAP_MS.
    const due = this.levelCount > INTERSTITIAL_FREE_LEVELS && (this.levelCount - INTERSTITIAL_FREE_LEVELS) % INTERSTITIAL_EVERY === 0;
    const now = Date.now();
    if (due && this.isInitialized && now - this.lastInterstitialAt >= INTERSTITIAL_GAP_MS) {
      this.lastInterstitialAt = now;
      try {
        await AdMob.showInterstitial();
        await this.prepareInterstitial();
      } catch (e) {
        await this.prepareInterstitial();
      }
    }
  }

  async prepareRewarded() {
    if (!this.isInitialized) return;
    try {
      await AdMob.prepareRewardVideoAd({
        adId: this.rewardedId,
        isTesting: false,
      });
    } catch (e) {}
  }

  async showRewarded(onRewardEarned) {
    if (!this.isInitialized) {
      // Web browser par test karte waqt seedha reward de dein
      if (typeof onRewardEarned === 'function') onRewardEarned();
      return true;
    }

    return new Promise(async (resolve) => {
      let rewarded = false;
      const rewardListener = await AdMob.addListener(RewardAdPluginEvents.Rewarded, () => {
        rewarded = true;
        if (typeof onRewardEarned === 'function') onRewardEarned();
      });

      const dismissListener = await AdMob.addListener(RewardAdPluginEvents.Dismissed, async () => {
        rewardListener.remove();
        dismissListener.remove();
        await this.prepareRewarded();
        resolve(rewarded);
      });

      try {
        await AdMob.showRewardVideoAd();
      } catch (e) {
        rewardListener.remove();
        dismissListener.remove();
        await this.prepareRewarded();
        resolve(false);
      }
    });
  }
}

export const adManager = new AdManager();
export default adManager;
