/**
 * Canonical V6.0 schema for D67 two-layer site copy dictionary (`apps/web/src/config/site-copy.ts`
 * + `site_settings['site.copy_overrides']`).
 *
 * `CopyOverrideKey` is strictly auto-derived from the leaf dot-paths of `SiteCopyCatalog`.
 */

export interface SiteCopyCatalog {
  readonly prologue: {
    readonly brandTitle: string;
    readonly brandLatin: string;
    readonly brandSubtitle: string;
    readonly sealAriaLabel: string;
    readonly primaryActionLabel: string;
    readonly secondaryActionLabel: string;
    readonly colophonLabel: string;
    readonly themeLightLabel: string;
    readonly themeDarkLabel: string;
    readonly themeSwitchAriaLabel: string;
    readonly paperSelectorTitle: string;
    readonly paperWashi: string;
    readonly paperPorcelain: string;
    readonly paperDawn: string;
    readonly paperGallery: string;
    readonly audioToggleAriaLabel: string;
  };
  readonly chrome: {
    readonly siteTitle: string;
    readonly siteDescription: string;
    readonly topbar: {
      readonly estLabel: string;
      readonly themeToggleAria: string;
      readonly themeLightFull: string;
      readonly themeDarkFull: string;
      readonly paperSectionLabel: string;
      readonly accountMenuProfile: string;
      readonly accountMenuUpload: string;
      readonly accountMenuDrawer: string;
      readonly accountMenuManage: string;
    };
    readonly nav: {
      readonly brandHomeAriaLabel: string;
      readonly powlshaw: string;
      readonly events: string;
      readonly reading: string;
      readonly lab: string;
      readonly reviews: string;
      readonly salon: string;
      readonly wander: string;
      readonly search: string;
      readonly searchShortcutMac: string;
      readonly searchShortcutOther: string;
      readonly inbox: string;
      readonly inboxUnreadTemplate: string;
      readonly upload: string;
      readonly login: string;
      readonly logout: string;
      readonly mobileDrawerOpen: string;
      readonly mobileDrawerClose: string;
      readonly mobileDrawerTitle: string;
    };
    readonly readerBar: {
      readonly back: string;
      readonly backCompact: string;
      readonly standardPaper: string;
      readonly standardPaperCompact: string;
      readonly originalSkin: string;
      readonly toc: string;
      readonly bubblesToggle: string;
      readonly coReadingMode: string;
      readonly spoilerLockOn: string;
      readonly spoilerLockOff: string;
      readonly fontDecrease: string;
      readonly fontIncrease: string;
      readonly fontDecreaseAria: string;
      readonly fontIncreaseAria: string;
      readonly mobileToolsTrigger: string;
      readonly lightOnlyNotice: string;
      readonly customOnlyNotice: string;
    };
    readonly status: {
      readonly loadingDelayed: string;
      readonly offlineBanner: string;
      readonly onlineRestored: string;
      readonly successPrefix: string;
      readonly errorPrefix: string;
      readonly dangerPrefix: string;
    };
    readonly glyphs: {
      readonly trackLiterary: string;
      readonly trackFantasy: string;
      readonly trackScifi: string;
      readonly trackOutOfComp: string;
      readonly trackSpecial: string;
      readonly trackTeaRoom: string;
      readonly trackAriaTemplate: string;
      readonly stampNew: string;
      readonly stampUpdated: string;
      readonly stampFinalist: string;
    };
    readonly colophon: {
      readonly foundedLabel: string;
      readonly line1: string;
      readonly line2: string;
      readonly line3: string;
      readonly rssLabel: string;
      readonly aboutLabel: string;
      readonly backToPrologue: string;
    };
    readonly searchModal: {
      readonly dialogTitle: string;
      readonly inputPlaceholder: string;
      readonly quickLinksHeading: string;
      readonly groupWorks: string;
      readonly groupAuthors: string;
      readonly groupReviews: string;
      readonly groupEssays: string;
      readonly groupSalon: string;
      readonly groupBookChapters: string;
      readonly groupMyBubbles: string;
      readonly spoilerFoldLabel: string;
      readonly keyboardHint: string;
      readonly closeLabel: string;
    };
  };
  readonly pages: {
    readonly home: {
      readonly mainEventEyebrow: string;
      readonly specialEventEyebrow: string;
      readonly offseasonEyebrow: string;
      readonly offseasonTitle: string;
      readonly offseasonLead: string;
      readonly keywordsLabel: string;
      readonly enterDirectoryLink: string;
      readonly enterReviewsLink: string;
      readonly enterAskboxLink: string;
      readonly clockFallbackQuote: string;
      readonly recentWorksEyebrow: string;
      readonly viewAllWorksLink: string;
      readonly chronicleEyebrow: string;
      readonly chronicleEditionSuffix: string;
      readonly chronicleSpecialLabel: string;
      readonly bulletinsEyebrow: string;
      readonly bulletinPinnedBadge: string;
      readonly bulletinExpandAction: string;
      readonly bulletinCollapseAction: string;
    };
    readonly wander: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly drawAction: string;
      readonly trayHint: string;
      readonly noteDialogSubmit: string;
      readonly noteDialogCancel: string;
      readonly drawPoolAll: string;
      readonly drawPoolWorks: string;
      readonly drawPoolReviews: string;
      readonly shuffleRoomAction: string;
      readonly arrangeRoomAction: string;
      readonly addNoteAction: string;
      readonly addNoteDialogTitle: string;
      readonly addNotePlaceholder: string;
      readonly gridToggleLabel: string;
      readonly marqueeSelectHint: string;
      readonly tiltHandleHint: string;
      readonly maxBlocksReachedNotice: string;
      readonly exportPostcardAction: string;
      readonly exportCanvasAction: string;
      readonly copyShareLinkAction: string;
      readonly shareLinkCopiedNotice: string;
      readonly hashTooLongNotice: string;
      readonly trayHeading: string;
      readonly sendToRoomAction: string;
      readonly openOriginalWork: string;
      readonly axisMaterialBare: string;
      readonly axisMaterialSheet: string;
      readonly axisMaterialFrame: string;
      readonly axisScaleNote: string;
      readonly axisScaleBody: string;
      readonly axisScalePull: string;
      readonly axisInkPrimary: string;
      readonly axisInkMuted: string;
      readonly axisOrientHorizontal: string;
      readonly axisOrientVertical: string;
      readonly axisRotateReset: string;
      readonly axisPinAction: string;
      readonly axisLinkSilkAction: string;
      readonly axisRemoveAction: string;
    };
    readonly search: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly queryPlaceholder: string;
      readonly tabTable: string;
      readonly tabTimeline: string;
      readonly sortLabel: string;
      readonly sortPublishedDesc: string;
      readonly sortPublishedAsc: string;
      readonly sortWordsDesc: string;
      readonly sortWordsAsc: string;
      readonly sortEditionDesc: string;
      readonly sortEditionAsc: string;
      readonly includeFilterLabel: string;
      readonly excludeFilterLabel: string;
      readonly motifTagFilterLabel: string;
      readonly resetFilters: string;
      readonly conflictExcludeWinsNotice: string;
      readonly loadMore: string;
      readonly addToBasket: string;
      readonly removeFromBasket: string;
      readonly basketStatusTemplate: string;
      readonly basketClearDanger: string;
      readonly exportEpubAction: string;
      readonly printA5Action: string;
      readonly openSaddleStitchTool: string;
      readonly saddleStitchTitle: string;
      readonly saddleStitchDropHint: string;
      readonly overPageLimitWarning: string;
      readonly skippedUnavailableWorksNotice: string;
    };
    readonly about: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly floorplanTitle: string;
      readonly floorplanAccessibleHeading: string;
      readonly charterEyebrow: string;
      readonly evolutionEyebrow: string;
      readonly evolutionSummary: string;
    };
    readonly auth: {
      readonly loginEyebrow: string;
      readonly loginTitle: string;
      readonly loginLead: string;
      readonly usernameLabel: string;
      readonly passwordLabel: string;
      readonly loginSubmit: string;
      readonly goRegisterLink: string;
      readonly goResetPasswordLink: string;
      readonly registerEyebrow: string;
      readonly registerTitle: string;
      readonly registerLead: string;
      readonly inviteCodeLabel: string;
      readonly initialPenNameLabel: string;
      readonly registerSubmit: string;
      readonly resetEyebrow: string;
      readonly resetTitle: string;
      readonly resetLead: string;
      readonly resetTokenLabel: string;
      readonly newPasswordLabel: string;
      readonly resetSubmit: string;
    };
    readonly authorProfile: {
      readonly eyebrow: string;
      readonly tabOverview: string;
      readonly tabWorks: string;
      readonly tabReviews: string;
      readonly tabReading: string;
      readonly tabAskbox: string;
      readonly expandAllTemplate: string;
      readonly relatedAuthorsLabel: string;
      readonly privateDrawerEntry: string;
      readonly viewGridWall: string;
      readonly viewTextList: string;
      readonly askboxComposeLink: string;
    };
    readonly work: {
      readonly wordCountTemplate: string;
      readonly motifTagLabel: string;
      readonly bgmBoxTrigger: string;
      readonly prevChapter: string;
      readonly chapterDirectory: string;
      readonly nextChapter: string;
      readonly likeAction: string;
      readonly markWish: string;
      readonly markReading: string;
      readonly markDone: string;
      readonly markDrawerTitle: string;
      readonly markTagsPlaceholder: string;
      readonly markMemoPlaceholder: string;
      readonly markPublicLabel: string;
      readonly markSaveAction: string;
      readonly backlinksHeading: string;
      readonly backlinkVolumeLabel: string;
      readonly backlinkReviewsTemplate: string;
      readonly backlinkSalonHeading: string;
      readonly viewSkinSourceAction: string;
      readonly viewSkinSourceTitle: string;
      readonly skinArtistNoteHeading: string;
      readonly prevWorkInVolume: string;
      readonly nextWorkInVolume: string;
      readonly randomWalkAction: string;
      readonly addToBasketAction: string;
      readonly skinGroupEditorial: string;
      readonly skinGroupPoetry: string;
      readonly skinGroupDossier: string;
      readonly skinGroupMultimodal: string;
      readonly commentsHeading: string;
      readonly commentPlaceholder: string;
      readonly commentSubmit: string;
      readonly replyAction: string;
      readonly deleteCommentDanger: string;
      readonly authorBadge: string;
      readonly blindAuthorOptInTemplate: string;
      readonly blindAuthorTimingHint: string;
      readonly removedCommentPlaceholder: string;
      readonly internalCollectionPlaceholder: string;
    };
    readonly powlshaw: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly wheelAriaLabel: string;
      readonly ruleGen1To3: string;
      readonly ruleGen4: string;
      readonly ruleGen5Plus: string;
      readonly ruleGen10Plus: string;
      readonly enterReviewsLink: string;
      readonly enterAskboxLink: string;
      readonly enterTalkSummaryLink: string;
      readonly addEditionToBasket: string;
    };
    readonly events: {
      readonly activitiesByEdition: string;
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly wheelAriaLabel: string;
      readonly statusPrep: string;
      readonly statusWriting: string;
      readonly statusReview: string;
      readonly statusTalk: string;
      readonly statusArchived: string;
      readonly errataSectionTitle: string;
      readonly enterTalkSummaryLink: string;
      readonly blindImmediateDisclaimer: string;
      readonly addVolumeToBasket: string;
    };
    readonly reviews: {
      readonly eyebrow: string;
      readonly overviewTitle: string;
      readonly overviewLead: string;
      readonly groupMainEvents: string;
      readonly groupSpecialEvents: string;
      readonly titleSuffix: string;
      readonly modeSilkCanvas: string;
      readonly modeBookReader: string;
      readonly allTrailsLabel: string;
      readonly toggleVerticalShortOn: string;
      readonly toggleVerticalShortOff: string;
      readonly writeReviewAction: string;
      readonly writeReviewTitleTemplate: string;
      readonly freeAliasHint: string;
      readonly freeAliasPlaceholder: string;
      readonly swapAliasAction: string;
      readonly bindProfileOption: string;
      readonly compareOriginalAction: string;
      readonly promptDimensionsTrigger: string;
      readonly promptDimensionsList: string;
      readonly hotCitedParagraphsTemplate: string;
      readonly submitReviewAction: string;
      readonly antiConformityFoldTemplate: string;
      readonly expandPeerReviewsAction: string;
      readonly matrixDrawerTrigger: string;
      readonly matrixStatsTemplate: string;
      readonly filterAll: string;
      readonly filterCitedOrSeconded: string;
      readonly filterUnreviewedByMe: string;
      readonly votePass: string;
      readonly voteFail: string;
      readonly voteAbstain: string;
      readonly secondAction: string;
      readonly secondedLabel: string;
      readonly citeSelectionAction: string;
      readonly citedByCountTemplate: string;
      readonly addPostscriptAction: string;
      readonly expandMorePostscriptsTemplate: string;
      readonly quoteRevisedBadge: string;
      readonly removedReviewPlaceholder: string;
      readonly archivedRemovedFoldTitle: string;
      readonly exportPublicWorkbook: string;
      readonly askboxTitle: string;
      readonly askboxRealNameOption: string;
      readonly askboxAnonymousOption: string;
      readonly askboxAnonymousDisplayName: string;
      readonly askboxQuestionPlaceholder: string;
      readonly askboxLimitHint: string;
      readonly askboxSubmitAction: string;
      readonly askboxClosedNotice: string;
      readonly askboxHeldForRevealNotice: string;
      readonly askboxExportCardsAction: string;
    };
    readonly reading: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly statusRecruiting: string;
      readonly statusActive: string;
      readonly statusConcluded: string;
      readonly enrollAction: string;
      readonly enrollDialogTitle: string;
      readonly enrollSpoilerLockLabel: string;
      readonly continueReadingAction: string;
      readonly publicEnrolledCountTemplate: string;
      readonly scheduleHeading: string;
      readonly progressMatrixTitle: string;
      readonly tocDrawerTrigger: string;
      readonly notesDrawerTrigger: string;
      readonly spoilerLockedChapterLabel: string;
      readonly essaysHeading: string;
      readonly writeEssayAction: string;
      readonly essaySpoilerFoldTemplate: string;
      readonly filterAllPartners: string;
      readonly filterMineOnly: string;
      readonly chapterNotesHeading: string;
      readonly chapterNoteModeLabel: string;
      readonly quoteBubbleModeLabel: string;
      readonly chapterNotePlaceholder: string;
      readonly forwardMarkConfirmTemplate: string;
      readonly bubbleSharedOption: string;
      readonly bubblePrivateOption: string;
      readonly bubbleSubmitAction: string;
      readonly reactionClever: string;
      readonly reactionAgree: string;
      readonly withdrawnBubblePlaceholder: string;
      readonly orphanedBubblesFoldTitle: string;
      readonly finishBookMarkPrompt: string;
      readonly essayTitleLabel: string;
      readonly essayPublicQuoteLimitHint: string;
      readonly essayNotesDrawerTitle: string;
    };
    readonly salon: {
      readonly publishFolioAction: string;
      readonly readAction: string;
      readonly clearFilters: string;
      readonly newNoteAction: string;
      readonly foliosHeading: string;
      readonly foliosLead: string;
      readonly enterFoliosAction: string;
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly notesHeading: string;
      readonly threadsHeading: string;
      readonly backToPortal: string;
      readonly enterNotesAction: string;
      readonly enterThreadsAction: string;
      readonly filterAll: string;
      readonly filterSingleWork: string;
      readonly filterAnthology: string;
      readonly filterFree: string;
      readonly sortByActivity: string;
      readonly sortByCreated: string;
      readonly newNotePlaceholder: string;
      readonly publishNoteAction: string;
      readonly newThreadAction: string;
      readonly onlyOpToggle: string;
      readonly quoteSelectionAction: string;
      readonly replyFloorTemplate: string;
      readonly workMentionPrefix: string;
      readonly workMicroCardPrefix: string;
      readonly sendHighlightToNotesAction: string;
      readonly threadBibliographyHeading: string;
      readonly anthologyAutoTriggerTemplate: string;
      readonly proposalOpenBadge: string;
      readonly proposalAdoptedBadge: string;
      readonly proposalArchivedBadge: string;
      readonly pinnedBadge: string;
      readonly editedSuffix: string;
      readonly collapsedExpandAction: string;
      readonly deletePostDanger: string;
      readonly deletedPostPlaceholder: string;
    };
    readonly lab: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly statusComingSoon: string;
      readonly statusPlanning: string;
      readonly itemLoreTitle: string;
      readonly itemLoreLead: string;
      readonly itemCrisisTitle: string;
      readonly itemCrisisLead: string;
      readonly itemExchangeTitle: string;
      readonly itemExchangeLead: string;
      readonly itemRelayTitle: string;
      readonly itemRelayLead: string;
      readonly itemMapTitle: string;
      readonly itemMapLead: string;
      readonly itemBpTitle: string;
      readonly itemBpLead: string;
      readonly itemPawlkmonTitle: string;
      readonly itemPawlkmonLead: string;
    };
    readonly inbox: {
      readonly eyebrow: string;
      readonly title: string;
      readonly tabAll: string;
      readonly tabUnread: string;
      readonly markAllReadAction: string;
      readonly rssSettingsTrigger: string;
      readonly rssGenerateAction: string;
      readonly rssResetDanger: string;
      readonly rssOneTimeSecretHint: string;
    };
  };
  readonly desk: {
    readonly eyebrow: string;
    readonly title: string;
    readonly navDraftsAndWorks: string;
    readonly navNewWork: string;
    readonly navPrivateDrawer: string;
    readonly navPenNames: string;
    readonly navHistoricalClaims: string;
    readonly navAccountSettings: string;
    readonly navCuratorConsole: string;
    readonly navAdminConsole: string;
    readonly editor: {
      readonly modeZen: string;
      readonly modeSplit: string;
      readonly structureSingle: string;
      readonly structureMultiChapter: string;
      readonly motifTagLabel: string;
      readonly motifTagPlaceholder: string;
      readonly autosaveSavedHint: string;
      readonly autosaveSavingHint: string;
      readonly importDocxOrMdHint: string;
      readonly markEnglishAction: string;
      readonly imageDimAuto: string;
      readonly imageDimForce: string;
      readonly imageDimExempt: string;
      readonly imagePaperizeLabel: string;
      readonly panePresets: string;
      readonly paneCustomCss: string;
      readonly shareCustomCssSourceLabel: string;
      readonly paneAttachments: string;
      readonly paneRevisions: string;
      readonly colorFollowSite: string;
      readonly colorLightOnly: string;
      readonly colorCustomOnly: string;
      readonly indentCjk: string;
      readonly indentModern: string;
      readonly fleuronLabel: string;
      readonly fleuronCjkRings: string;
      readonly fleuronFeather: string;
      readonly fleuronTwig: string;
      readonly fleuronEclipsePhases: string;
      readonly fleuronArchPortal: string;
      readonly saveDraftAction: string;
      readonly publishAction: string;
      readonly publishUpdateAction: string;
      readonly withdrawToDraftDanger: string;
      readonly deleteDraftDanger: string;
      readonly cssColorOnlyWarning: string;
    };
    readonly drawer: {
      readonly title: string;
      readonly tabDrafts: string;
      readonly tabHighlights: string;
      readonly tabAskboxQueue: string;
      readonly pauseAskboxToggle: string;
      readonly batchArchiveAction: string;
      readonly silentMuteSenderDanger: string;
      readonly reportQuestionDanger: string;
      readonly coauthorMuteNotice: string;
    };
    readonly claims: {
      readonly title: string;
      readonly lead: string;
      readonly searchPlaceholder: string;
      readonly isolateOnApproveLabel: string;
      readonly proofNoteLabel: string;
      readonly submitClaimAction: string;
    };
    readonly curator: {
      readonly title: string;
      readonly conflictOfInterestBanner: string;
      readonly exportEditorWorkbook: string;
      readonly importEditorWorkbook: string;
      readonly confirmAdvancementTitle: string;
      readonly confirmRevealDanger: string;
    };
    readonly admin: {
      readonly title: string;
      readonly invitesHeading: string;
      readonly usersHeading: string;
      readonly issueResetTokenAction: string;
      readonly claimsApprovalHeading: string;
      readonly workTakedownAction: string;
      readonly workTakedownConfirmNotice: string;
      readonly readingAdminHeading: string;
      readonly readingCopyrightNotice: string;
      readonly readingEmergencyTakedownDanger: string;
      readonly copyOverridesHeading: string;
      readonly epigraphPoolHeading: string;
      readonly prologueAudioHeading: string;
      readonly bulletinsAndCharterHeading: string;
    };
  };
  readonly empty: {
    readonly binderyNoEligible: string;
    readonly inviteListEmpty: string;
    readonly usersEmpty: string;
    readonly worksEmpty: string;
    readonly claimsHistoryEmpty: string;
    readonly essayHighlightsEmpty: string;
    readonly sidenotesEmpty: string;
    readonly revisionsEmpty: string;
    readonly penNamesEmpty: string;
    readonly manageEmptyPending: string;
    readonly manageEmptyHeld: string;
    readonly manageEmptyPublic: string;
    readonly notesCountEmpty: string;
    readonly silkSelection: string;
    readonly curatorEvents: string;
    readonly reviewsPast: string;
    readonly bookshelfFiltered: string;
    readonly bookshelf: string;
    readonly authorProfilePreparing: string;
    readonly authorWorks: string;
    readonly authorReviews: string;
    readonly authorReading: string;
    readonly authorAskbox: string;
    readonly homeRecentWorks: string;
    readonly homeBulletins: string;
    readonly wanderEmptyRoom: string;
    readonly searchFiltered: string;
    readonly searchNoResultsTemplate: string;
    readonly searchClearAction: string;
    readonly workComments: string;
    readonly eventTrackSubmissions: string;
    readonly reviewsOverview: string;
    readonly reviewsEventEmpty: string;
    readonly reviewsFiltered: string;
    readonly askboxPublic: string;
    readonly readingBooks: string;
    readonly readingEssays: string;
    readonly readingChapterBubbles: string;
    readonly currentPeriod: string;
    readonly mainEvents: string;
    readonly specialEvents: string;
    readonly salonFolios: string;
    readonly salonFoliosFiltered: string;
    readonly salonNotes: string;
    readonly salonThreads: string;
    readonly inboxNotifications: string;
    readonly drawerDrafts: string;
    readonly drawerHighlights: string;
    readonly drawerAskboxQueue: string;
  };
  readonly errors: {
    readonly notFoundEyebrow: string;
    readonly notFoundTitle: string;
    readonly notFoundDescription: string;
    readonly notFoundWanderAction: string;
    readonly notFoundHomeAction: string;
    readonly forbiddenEyebrow: string;
    readonly forbiddenTitle: string;
    readonly forbiddenDescription: string;
    readonly forbiddenLoginAction: string;
    readonly forbiddenHomeAction: string;
    readonly readingTakenDownTitle: string;
    readonly readingTakenDownDescription: string;
    readonly serviceUnavailableTitle: string;
    readonly serviceUnavailableDescription: string;
    readonly unexpectedErrorTitle: string;
    readonly unexpectedErrorDescription: string;
    readonly retryAction: string;
    readonly unauthorized: string;
    readonly rateLimited: string;
    readonly versionConflict: string;
    readonly inviteCodeInvalid: string;
    readonly resetTokenExpired: string;
    readonly capabilityDeferredBlocked: string;
    readonly missingNonCompetingTrustee: string;
    readonly selfPassVoteBlocked: string;
    readonly duplicateReviewVoteBlocked: string;
    readonly publicEssayQuoteLimitExceeded: string;
    readonly salonEditWindowExpired: string;
    readonly blindWorkPublicQuoteBlocked: string;
    readonly readingBookPublicQuoteBlocked: string;
  };
}

export type DotLeafPaths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${DotLeafPaths<T[K]>}`;
}[keyof T & string];

/**
 * Strictly auto-derived union of every overridable leaf dot-path in `SiteCopyCatalog`.
 */
export type CopyOverrideKey = DotLeafPaths<SiteCopyCatalog>;

type KeyShape<T> = {
  readonly [K in keyof T]: T[K] extends string ? true : KeyShape<T[K]>;
};

const SITE_COPY_KEY_SHAPE = {
  prologue: {
    brandTitle: true,
    brandLatin: true,
    brandSubtitle: true,
    sealAriaLabel: true,
    primaryActionLabel: true,
    secondaryActionLabel: true,
    colophonLabel: true,
    themeLightLabel: true,
    themeDarkLabel: true,
    themeSwitchAriaLabel: true,
    paperSelectorTitle: true,
    paperWashi: true,
    paperPorcelain: true,
    paperDawn: true,
    paperGallery: true,
    audioToggleAriaLabel: true,
  },
  chrome: {
    siteTitle: true,
    siteDescription: true,
    topbar: {
      estLabel: true,
      themeToggleAria: true,
      themeLightFull: true,
      themeDarkFull: true,
      paperSectionLabel: true,
      accountMenuProfile: true,
      accountMenuUpload: true,
      accountMenuDrawer: true,
      accountMenuManage: true,
    },
    nav: {
      brandHomeAriaLabel: true,
      powlshaw: true,
      events: true,
      reading: true,
      lab: true,
      reviews: true,
      salon: true,
      wander: true,
      search: true,
      searchShortcutMac: true,
      searchShortcutOther: true,
      inbox: true,
      inboxUnreadTemplate: true,
      upload: true,
      login: true,
      logout: true,
      mobileDrawerOpen: true,
      mobileDrawerClose: true,
      mobileDrawerTitle: true,
    },
    readerBar: {
      back: true,
      backCompact: true,
      standardPaper: true,
      standardPaperCompact: true,
      originalSkin: true,
      toc: true,
      bubblesToggle: true,
      coReadingMode: true,
      spoilerLockOn: true,
      spoilerLockOff: true,
      fontDecrease: true,
      fontIncrease: true,
      fontDecreaseAria: true,
      fontIncreaseAria: true,
      mobileToolsTrigger: true,
      lightOnlyNotice: true,
      customOnlyNotice: true,
    },
    status: {
      loadingDelayed: true,
      offlineBanner: true,
      onlineRestored: true,
      successPrefix: true,
      errorPrefix: true,
      dangerPrefix: true,
    },
    glyphs: {
      trackLiterary: true,
      trackFantasy: true,
      trackScifi: true,
      trackOutOfComp: true,
      trackSpecial: true,
      trackTeaRoom: true,
      trackAriaTemplate: true,
      stampNew: true,
      stampUpdated: true,
      stampFinalist: true,
    },
    colophon: {
      foundedLabel: true,
      line1: true,
      line2: true,
      line3: true,
      rssLabel: true,
      aboutLabel: true,
      backToPrologue: true,
    },
    searchModal: {
      dialogTitle: true,
      inputPlaceholder: true,
      quickLinksHeading: true,
      groupWorks: true,
      groupAuthors: true,
      groupReviews: true,
      groupEssays: true,
      groupSalon: true,
      groupBookChapters: true,
      groupMyBubbles: true,
      spoilerFoldLabel: true,
      keyboardHint: true,
      closeLabel: true,
    },
  },
  pages: {
    home: {
      mainEventEyebrow: true,
      specialEventEyebrow: true,
      offseasonEyebrow: true,
      offseasonTitle: true,
      offseasonLead: true,
      keywordsLabel: true,
      enterDirectoryLink: true,
      enterReviewsLink: true,
      enterAskboxLink: true,
      clockFallbackQuote: true,
      recentWorksEyebrow: true,
      viewAllWorksLink: true,
      chronicleEyebrow: true,
      chronicleEditionSuffix: true,
      chronicleSpecialLabel: true,
      bulletinsEyebrow: true,
      bulletinPinnedBadge: true,
      bulletinExpandAction: true,
      bulletinCollapseAction: true,
    },
    wander: {
      eyebrow: true,
      title: true,
      lead: true,
      drawAction: true,
      trayHint: true,
      noteDialogSubmit: true,
      noteDialogCancel: true,
      drawPoolAll: true,
      drawPoolWorks: true,
      drawPoolReviews: true,
      shuffleRoomAction: true,
      arrangeRoomAction: true,
      addNoteAction: true,
      addNoteDialogTitle: true,
      addNotePlaceholder: true,
      gridToggleLabel: true,
      marqueeSelectHint: true,
      tiltHandleHint: true,
      maxBlocksReachedNotice: true,
      exportPostcardAction: true,
      exportCanvasAction: true,
      copyShareLinkAction: true,
      shareLinkCopiedNotice: true,
      hashTooLongNotice: true,
      trayHeading: true,
      sendToRoomAction: true,
      openOriginalWork: true,
      axisMaterialBare: true,
      axisMaterialSheet: true,
      axisMaterialFrame: true,
      axisScaleNote: true,
      axisScaleBody: true,
      axisScalePull: true,
      axisInkPrimary: true,
      axisInkMuted: true,
      axisOrientHorizontal: true,
      axisOrientVertical: true,
      axisRotateReset: true,
      axisPinAction: true,
      axisLinkSilkAction: true,
      axisRemoveAction: true,
    },
    search: {
      eyebrow: true,
      title: true,
      lead: true,
      queryPlaceholder: true,
      tabTable: true,
      tabTimeline: true,
      sortLabel: true,
      sortPublishedDesc: true,
      sortPublishedAsc: true,
      sortWordsDesc: true,
      sortWordsAsc: true,
      sortEditionDesc: true,
      sortEditionAsc: true,
      includeFilterLabel: true,
      excludeFilterLabel: true,
      motifTagFilterLabel: true,
      resetFilters: true,
      conflictExcludeWinsNotice: true,
      loadMore: true,
      addToBasket: true,
      removeFromBasket: true,
      basketStatusTemplate: true,
      basketClearDanger: true,
      exportEpubAction: true,
      printA5Action: true,
      openSaddleStitchTool: true,
      saddleStitchTitle: true,
      saddleStitchDropHint: true,
      overPageLimitWarning: true,
      skippedUnavailableWorksNotice: true,
    },
    about: {
      eyebrow: true,
      title: true,
      lead: true,
      floorplanTitle: true,
      floorplanAccessibleHeading: true,
      charterEyebrow: true,
      evolutionEyebrow: true,
      evolutionSummary: true,
    },
    auth: {
      loginEyebrow: true,
      loginTitle: true,
      loginLead: true,
      usernameLabel: true,
      passwordLabel: true,
      loginSubmit: true,
      goRegisterLink: true,
      goResetPasswordLink: true,
      registerEyebrow: true,
      registerTitle: true,
      registerLead: true,
      inviteCodeLabel: true,
      initialPenNameLabel: true,
      registerSubmit: true,
      resetEyebrow: true,
      resetTitle: true,
      resetLead: true,
      resetTokenLabel: true,
      newPasswordLabel: true,
      resetSubmit: true,
    },
    authorProfile: {
      eyebrow: true,
      tabOverview: true,
      tabWorks: true,
      tabReviews: true,
      tabReading: true,
      tabAskbox: true,
      expandAllTemplate: true,
      relatedAuthorsLabel: true,
      privateDrawerEntry: true,
      viewGridWall: true,
      viewTextList: true,
      askboxComposeLink: true,
    },
    work: {
      wordCountTemplate: true,
      motifTagLabel: true,
      bgmBoxTrigger: true,
      prevChapter: true,
      chapterDirectory: true,
      nextChapter: true,
      likeAction: true,
      markWish: true,
      markReading: true,
      markDone: true,
      markDrawerTitle: true,
      markTagsPlaceholder: true,
      markMemoPlaceholder: true,
      markPublicLabel: true,
      markSaveAction: true,
      backlinksHeading: true,
      backlinkVolumeLabel: true,
      backlinkReviewsTemplate: true,
      backlinkSalonHeading: true,
      viewSkinSourceAction: true,
      viewSkinSourceTitle: true,
      skinArtistNoteHeading: true,
      prevWorkInVolume: true,
      nextWorkInVolume: true,
      randomWalkAction: true,
      addToBasketAction: true,
      skinGroupEditorial: true,
      skinGroupPoetry: true,
      skinGroupDossier: true,
      skinGroupMultimodal: true,
      commentsHeading: true,
      commentPlaceholder: true,
      commentSubmit: true,
      replyAction: true,
      deleteCommentDanger: true,
      authorBadge: true,
      blindAuthorOptInTemplate: true,
      blindAuthorTimingHint: true,
      removedCommentPlaceholder: true,
      internalCollectionPlaceholder: true,
    },
    powlshaw: {
      eyebrow: true,
      title: true,
      lead: true,
      wheelAriaLabel: true,
      ruleGen1To3: true,
      ruleGen4: true,
      ruleGen5Plus: true,
      ruleGen10Plus: true,
      enterReviewsLink: true,
      enterAskboxLink: true,
      enterTalkSummaryLink: true,
      addEditionToBasket: true,
    },
    events: {
      activitiesByEdition: true,
      eyebrow: true,
      title: true,
      lead: true,
      wheelAriaLabel: true,
      statusPrep: true,
      statusWriting: true,
      statusReview: true,
      statusTalk: true,
      statusArchived: true,
      errataSectionTitle: true,
      enterTalkSummaryLink: true,
      blindImmediateDisclaimer: true,
      addVolumeToBasket: true,
    },
    reviews: {
      eyebrow: true,
      overviewTitle: true,
      overviewLead: true,
      groupMainEvents: true,
      groupSpecialEvents: true,
      titleSuffix: true,
      modeSilkCanvas: true,
      modeBookReader: true,
      allTrailsLabel: true,
      toggleVerticalShortOn: true,
      toggleVerticalShortOff: true,
      writeReviewAction: true,
      writeReviewTitleTemplate: true,
      freeAliasHint: true,
      freeAliasPlaceholder: true,
      swapAliasAction: true,
      bindProfileOption: true,
      compareOriginalAction: true,
      promptDimensionsTrigger: true,
      promptDimensionsList: true,
      hotCitedParagraphsTemplate: true,
      submitReviewAction: true,
      antiConformityFoldTemplate: true,
      expandPeerReviewsAction: true,
      matrixDrawerTrigger: true,
      matrixStatsTemplate: true,
      filterAll: true,
      filterCitedOrSeconded: true,
      filterUnreviewedByMe: true,
      votePass: true,
      voteFail: true,
      voteAbstain: true,
      secondAction: true,
      secondedLabel: true,
      citeSelectionAction: true,
      citedByCountTemplate: true,
      addPostscriptAction: true,
      expandMorePostscriptsTemplate: true,
      quoteRevisedBadge: true,
      removedReviewPlaceholder: true,
      archivedRemovedFoldTitle: true,
      exportPublicWorkbook: true,
      askboxTitle: true,
      askboxRealNameOption: true,
      askboxAnonymousOption: true,
      askboxAnonymousDisplayName: true,
      askboxQuestionPlaceholder: true,
      askboxLimitHint: true,
      askboxSubmitAction: true,
      askboxClosedNotice: true,
      askboxHeldForRevealNotice: true,
      askboxExportCardsAction: true,
    },
    reading: {
      eyebrow: true,
      title: true,
      lead: true,
      statusRecruiting: true,
      statusActive: true,
      statusConcluded: true,
      enrollAction: true,
      enrollDialogTitle: true,
      enrollSpoilerLockLabel: true,
      continueReadingAction: true,
      publicEnrolledCountTemplate: true,
      scheduleHeading: true,
      progressMatrixTitle: true,
      tocDrawerTrigger: true,
      notesDrawerTrigger: true,
      spoilerLockedChapterLabel: true,
      essaysHeading: true,
      writeEssayAction: true,
      essaySpoilerFoldTemplate: true,
      filterAllPartners: true,
      filterMineOnly: true,
      chapterNotesHeading: true,
      chapterNoteModeLabel: true,
      quoteBubbleModeLabel: true,
      chapterNotePlaceholder: true,
      forwardMarkConfirmTemplate: true,
      bubbleSharedOption: true,
      bubblePrivateOption: true,
      bubbleSubmitAction: true,
      reactionClever: true,
      reactionAgree: true,
      withdrawnBubblePlaceholder: true,
      orphanedBubblesFoldTitle: true,
      finishBookMarkPrompt: true,
      essayTitleLabel: true,
      essayPublicQuoteLimitHint: true,
      essayNotesDrawerTitle: true,
    },
    salon: {
      publishFolioAction: true,
      readAction: true,
      clearFilters: true,
      newNoteAction: true,
      foliosHeading: true,
      foliosLead: true,
      enterFoliosAction: true,
      eyebrow: true,
      title: true,
      lead: true,
      notesHeading: true,
      threadsHeading: true,
      backToPortal: true,
      enterNotesAction: true,
      enterThreadsAction: true,
      filterAll: true,
      filterSingleWork: true,
      filterAnthology: true,
      filterFree: true,
      sortByActivity: true,
      sortByCreated: true,
      newNotePlaceholder: true,
      publishNoteAction: true,
      newThreadAction: true,
      onlyOpToggle: true,
      quoteSelectionAction: true,
      replyFloorTemplate: true,
      workMentionPrefix: true,
      workMicroCardPrefix: true,
      sendHighlightToNotesAction: true,
      threadBibliographyHeading: true,
      anthologyAutoTriggerTemplate: true,
      proposalOpenBadge: true,
      proposalAdoptedBadge: true,
      proposalArchivedBadge: true,
      pinnedBadge: true,
      editedSuffix: true,
      collapsedExpandAction: true,
      deletePostDanger: true,
      deletedPostPlaceholder: true,
    },
    lab: {
      eyebrow: true,
      title: true,
      lead: true,
      statusComingSoon: true,
      statusPlanning: true,
      itemLoreTitle: true,
      itemLoreLead: true,
      itemCrisisTitle: true,
      itemCrisisLead: true,
      itemExchangeTitle: true,
      itemExchangeLead: true,
      itemRelayTitle: true,
      itemRelayLead: true,
      itemMapTitle: true,
      itemMapLead: true,
      itemBpTitle: true,
      itemBpLead: true,
      itemPawlkmonTitle: true,
      itemPawlkmonLead: true,
    },
    inbox: {
      eyebrow: true,
      title: true,
      tabAll: true,
      tabUnread: true,
      markAllReadAction: true,
      rssSettingsTrigger: true,
      rssGenerateAction: true,
      rssResetDanger: true,
      rssOneTimeSecretHint: true,
    },
  },
  desk: {
    eyebrow: true,
    title: true,
    navDraftsAndWorks: true,
    navNewWork: true,
    navPrivateDrawer: true,
    navPenNames: true,
    navHistoricalClaims: true,
    navAccountSettings: true,
    navCuratorConsole: true,
    navAdminConsole: true,
    editor: {
      modeZen: true,
      modeSplit: true,
      structureSingle: true,
      structureMultiChapter: true,
      motifTagLabel: true,
      motifTagPlaceholder: true,
      autosaveSavedHint: true,
      autosaveSavingHint: true,
      importDocxOrMdHint: true,
      markEnglishAction: true,
      imageDimAuto: true,
      imageDimForce: true,
      imageDimExempt: true,
      imagePaperizeLabel: true,
      panePresets: true,
      paneCustomCss: true,
      shareCustomCssSourceLabel: true,
      paneAttachments: true,
      paneRevisions: true,
      colorFollowSite: true,
      colorLightOnly: true,
      colorCustomOnly: true,
      indentCjk: true,
      indentModern: true,
      fleuronLabel: true,
      fleuronCjkRings: true,
      fleuronFeather: true,
      fleuronTwig: true,
      fleuronEclipsePhases: true,
      fleuronArchPortal: true,
      saveDraftAction: true,
      publishAction: true,
      publishUpdateAction: true,
      withdrawToDraftDanger: true,
      deleteDraftDanger: true,
      cssColorOnlyWarning: true,
    },
    drawer: {
      title: true,
      tabDrafts: true,
      tabHighlights: true,
      tabAskboxQueue: true,
      pauseAskboxToggle: true,
      batchArchiveAction: true,
      silentMuteSenderDanger: true,
      reportQuestionDanger: true,
      coauthorMuteNotice: true,
    },
    claims: {
      title: true,
      lead: true,
      searchPlaceholder: true,
      isolateOnApproveLabel: true,
      proofNoteLabel: true,
      submitClaimAction: true,
    },
    curator: {
      title: true,
      conflictOfInterestBanner: true,
      exportEditorWorkbook: true,
      importEditorWorkbook: true,
      confirmAdvancementTitle: true,
      confirmRevealDanger: true,
    },
    admin: {
      title: true,
      invitesHeading: true,
      usersHeading: true,
      issueResetTokenAction: true,
      claimsApprovalHeading: true,
      workTakedownAction: true,
      workTakedownConfirmNotice: true,
      readingAdminHeading: true,
      readingCopyrightNotice: true,
      readingEmergencyTakedownDanger: true,
      copyOverridesHeading: true,
      epigraphPoolHeading: true,
      prologueAudioHeading: true,
      bulletinsAndCharterHeading: true,
    },
  },
  empty: {
    binderyNoEligible: true,
    inviteListEmpty: true,
    usersEmpty: true,
    worksEmpty: true,
    claimsHistoryEmpty: true,
    essayHighlightsEmpty: true,
    sidenotesEmpty: true,
    revisionsEmpty: true,
    penNamesEmpty: true,
    manageEmptyPending: true,
    manageEmptyHeld: true,
    manageEmptyPublic: true,
    notesCountEmpty: true,
    silkSelection: true,
    curatorEvents: true,
    reviewsPast: true,
    bookshelfFiltered: true,
    bookshelf: true,
    authorProfilePreparing: true,
    authorWorks: true,
    authorReviews: true,
    authorReading: true,
    authorAskbox: true,
    homeRecentWorks: true,
    homeBulletins: true,
    wanderEmptyRoom: true,
    searchFiltered: true,
    searchNoResultsTemplate: true,
    searchClearAction: true,
    workComments: true,
    eventTrackSubmissions: true,
    reviewsOverview: true,
    reviewsEventEmpty: true,
    reviewsFiltered: true,
    askboxPublic: true,
    readingBooks: true,
    readingEssays: true,
    readingChapterBubbles: true,
    currentPeriod: true,
    mainEvents: true,
    specialEvents: true,
    salonFolios: true,
    salonFoliosFiltered: true,
    salonNotes: true,
    salonThreads: true,
    inboxNotifications: true,
    drawerDrafts: true,
    drawerHighlights: true,
    drawerAskboxQueue: true,
  },
  errors: {
    notFoundEyebrow: true,
    notFoundTitle: true,
    notFoundDescription: true,
    notFoundWanderAction: true,
    notFoundHomeAction: true,
    forbiddenEyebrow: true,
    forbiddenTitle: true,
    forbiddenDescription: true,
    forbiddenLoginAction: true,
    forbiddenHomeAction: true,
    readingTakenDownTitle: true,
    readingTakenDownDescription: true,
    serviceUnavailableTitle: true,
    serviceUnavailableDescription: true,
    unexpectedErrorTitle: true,
    unexpectedErrorDescription: true,
    retryAction: true,
    unauthorized: true,
    rateLimited: true,
    versionConflict: true,
    inviteCodeInvalid: true,
    resetTokenExpired: true,
    capabilityDeferredBlocked: true,
    missingNonCompetingTrustee: true,
    selfPassVoteBlocked: true,
    duplicateReviewVoteBlocked: true,
    publicEssayQuoteLimitExceeded: true,
    salonEditWindowExpired: true,
    blindWorkPublicQuoteBlocked: true,
    readingBookPublicQuoteBlocked: true,
  },
} as const satisfies KeyShape<SiteCopyCatalog>;

export function collectCopyLeafPaths(node: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      keys.push(...collectCopyLeafPaths(value as Record<string, unknown>, path));
    } else {
      keys.push(path);
    }
  }
  return keys;
}

export const COPY_OVERRIDE_KEYS: readonly CopyOverrideKey[] = Object.freeze(
  collectCopyLeafPaths(SITE_COPY_KEY_SHAPE) as CopyOverrideKey[],
);

const copyOverrideKeySet: ReadonlySet<string> = new Set<string>(COPY_OVERRIDE_KEYS);

export const MAX_COPY_OVERRIDE_LENGTH = 500;
export const DEFAULT_EPIGRAPH_COUNT = 12;
export const DEFAULT_EPIGRAPH_MIN_CHARS = 12;
export const DEFAULT_EPIGRAPH_MAX_CHARS = 44;

export function isCopyOverrideKey(value: unknown): value is CopyOverrideKey {
  return typeof value === "string" && copyOverrideKeySet.has(value);
}
