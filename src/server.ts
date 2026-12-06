import "./lib/error-capture";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { handleAdminRoute, verifyAdminSession } from "./server/admin-auth";
import { handleXseriesRoute } from "./server/xseries-controller";
import { handleCommerceRoute } from "./server/commerce-controller";
import { handleSurveyWalletRoute } from "./server/survey-wallet-controller";
import { getAuthenticatedUserId } from "./server/session-auth";
import { queryRtdb } from "./server/xseries-service-account";
import { getCreator } from "./server/commerce-service";
import { handleCampaignsRoute } from "./server/campaigns-controller";
import { handleContentVideoUpload } from "./server/content-media-controller";
import {
  getCpaOffers,
  getCpaWallet,
  recordCpaClick,
  handleCpaPostback,
  createOfferPromotionLink,
  settleCpaRevenue,
  markCpaCreatorPaid,
} from "./server/offerwall-service";
import { startXseriesDiscoveryScheduler } from "./server/xseries-discovery-runner";
import { handleStreamProxyRoute } from "./server/stream-proxy";
import { runFullAutomatedDiscovery, startDiscoveryScheduler } from "./server/discovery-runner";
import { runXTvSeriesDiscovery, startXTvSeriesScheduler } from "./server/xtv-series-runner";
import {
  fetchIptvChannels,
  getIptvStreamUrl,
  getIptvPlaybackInfo,
  getIptvPlaybackCandidates,
} from "./integrations/providers/iptv-org";
import { getIptvOrgGuide } from "./integrations/providers/iptv-org-epg";
import {
  fetchNexusChannels,
  getNexusChannel,
  getNexusGuide,
  getNexusPlaybackCandidates,
} from "./integrations/providers/iptv-nexus";
import { runShortsVerification } from "./server/shorts-verification";
import { handleSparkleStorageRoute } from "./server/sparkle-storage";
import { handleCpxLiveTvRoute } from...[truncated]