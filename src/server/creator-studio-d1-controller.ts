import { getAuthenticatedUserId } from "./session-auth";
import { queryRtdb } from "./xseries-service-account";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}
interface D1Database { prepare(sql: string): D1Statement; }
interface Env { XORATV_XSERIES_DB?: D1Database; }

const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const text = (value: unknown, max = 240) => typeof value === "string" ? value.trim().slice(0, max) : "";
const id = (prefix: string) => prefix + "_" + Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
const safeJson = (value: string | null | undefined, fallback: any) => { try { return value ? JSON.parse(value) : fallback; } catch { return fallback; } };

async function schema(db: D1Database) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS creator_channels (
    user_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, username TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active', channel_bio TEXT NOT NULL DEFAULT '',
    featured_title TEXT NOT NULL DEFAULT 'Your channel. Your stories.',
    featured_description TEXT NOT NULL DEFAULT 'Make your best work the first thing people discover on XoraTV.',
    featured_image_url TEXT, show_courses INTEGER NOT NULL DEFAULT 1,
    show_community INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS creator_courses (
    id TEXT PRIMARY KEY, creator_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
    price REAL NOT NULL DEFAULT 0, thumbnail_url TEXT, video_url TEXT, lessons_json TEXT NOT NULL DEFAULT '[]',
    content_post_id TEXT, unlock_points INTEGER, category TEXT, level TEXT,
    status TEXT NOT NULL DEFAULT 'published', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_creator_courses_owner ON creator_courses(creator_id, created_at)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS creator_promotion_links (
    token TEXT PRIMARY KEY, creator_id TEXT NOT NULL, service TEXT NOT NULL, course_id TEXT,
    label TEXT NOT NULL, target_path TEXT NOT NULL, clicks INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(creator_id, service, course_id)
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS creator_payout_details (
    user_id TEXT PRIMARY KEY, account_name TEXT NOT NULL, account_number TEXT NOT NULL,
    bank_name TEXT NOT NULL, updated_at TEXT NOT NULL
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS creator_payout_requests (
    id TEXT PRIMARY KEY, creator_id TEXT NOT NULL, payout_type TEXT NOT NULL,
    amount REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'NGN', status TEXT NOT NULL DEFAULT 'pending',
    bank_details_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_creator_payout_owner ON creator_payout_requests(creator_id, created_at)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS creator_studio_migrations (user_id TEXT PRIMARY KEY, migrated_at TEXT NOT NULL)").run();
}

async function migrateLegacyCreatorData(db: D1Database, userId: string) {
  const done = await db.prepare("SELECT user_id FROM creator_studio_migrations WHERE user_id=?").bind(userId).first();
  if (done) return;
  // Import only this creator's existing workspace records once. Normal reads and
  // writes after this point use D1; account authentication remains untouched.
  const legacyResults = await Promise.allSettled([
    queryRtdb(`commerce/creators/${userId}`),
    queryRtdb("commerce/courses"),
    queryRtdb(`commerce/payoutDetails/${userId}`),
    queryRtdb("commerce/promotionLinks"),
    queryRtdb("commerce/creatorPayoutRequests"),
  ]);
  const [creatorResult, coursesResult, payoutResult, linksResult, requestsResult] = legacyResults;
  const creator = creatorResult.status === "fulfilled" ? creatorResult.value as any : null;
  const allCourses = coursesResult.status === "fulfilled" ? coursesResult.value as any : null;
  const payout = payoutResult.status === "fulfilled" ? payoutResult.value as any : null;
  const allLinks = linksResult.status === "fulfilled" ? linksResult.value as any : null;
  const allRequests = requestsResult.status === "fulfilled" ? requestsResult.value as any : null;
  if (creator && typeof creator === "object") {
    await db.prepare(`INSERT OR IGNORE INTO creator_channels
      (user_id,display_name,username,status,channel_bio,featured_title,featured_description,featured_image_url,show_courses,show_community,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      userId, text(creator.displayName,80)||"Xora Creator",
      text(creator.username,24).replace(/^@/,"").toLowerCase()||("creator_"+userId.slice(0,8)),
      ["active","pending","suspended"].includes(creator.status)?creator.status:"active",
      text(creator.channelBio,280), text(creator.featuredTitle,100)||"Your channel. Your stories.",
      text(creator.featuredDescription,240)||"Make your best work the first thing people discover on XoraTV.",
      text(creator.featuredImageUrl,2048)||null, creator.showCourses===false?0:1, creator.showCommunity===false?0:1,
      text(creator.createdAt,40)||new Date().toISOString(), text(creator.updatedAt,40)||new Date().toISOString()
    ).run();
  }
  const courseValues = Array.isArray(allCourses)?allCourses:Object.values(allCourses||{});
  for (const item of courseValues as any[]) {
    if (!item || item.creatorId!==userId || !item.id) continue;
    await db.prepare(`INSERT OR IGNORE INTO creator_courses
      (id,creator_id,title,description,price,thumbnail_url,video_url,lessons_json,content_post_id,unlock_points,category,level,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      text(item.id,128),userId,text(item.title,120)||"Untitled course",text(item.description,500),
      Math.max(0,Number(item.price)||0),text(item.thumbnailUrl,2048)||null,text(item.videoUrl,2048)||null,
      JSON.stringify(Array.isArray(item.lessons)?item.lessons:[]),text(item.contentPostId,128)||null,
      Number(item.unlockPoints)||null,text(item.category,50)||null,text(item.level,30)||"Beginner",
      text(item.status,20)||"published",text(item.createdAt,40)||new Date().toISOString(),text(item.updatedAt,40)||new Date().toISOString()
    ).run();
  }
  if (payout && typeof payout==="object" && payout.accountNumber) {
    await db.prepare("INSERT OR IGNORE INTO creator_payout_details (user_id,account_name,account_number,bank_name,updated_at) VALUES (?,?,?,?,?)")
      .bind(userId,text(payout.accountName,120),text(payout.accountNumber,20),text(payout.bankName,120),text(payout.updatedAt,40)||new Date().toISOString()).run();
  }
  const linkValues=Array.isArray(allLinks)?allLinks:Object.values(allLinks||{});
  for (const item of linkValues as any[]) {
    if (!item || item.creatorId!==userId || !item.token || item.status==="revoked" || item.service==="special-prize") continue;
    await db.prepare(`INSERT OR IGNORE INTO creator_promotion_links
      (token,creator_id,service,course_id,label,target_path,clicks,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(text(item.token,80),userId,text(item.service,30),text(item.courseId,128)||null,text(item.label,120)||"Creator promotion",
        text(item.targetPath,2048)||"/",Math.max(0,Number(item.clicks)||0),text(item.createdAt,40)||new Date().toISOString(),text(item.updatedAt,40)||new Date().toISOString()).run();
  }
  const requestValues=Array.isArray(allRequests)?allRequests:Object.values(allRequests||{});
  for (const item of requestValues as any[]) {
    if (!item || item.creatorId!==userId || !item.id) continue;
    await db.prepare(`INSERT OR IGNORE INTO creator_payout_requests
      (id,creator_id,payout_type,amount,currency,status,bank_details_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(text(item.id,128),userId,text(item.payoutType,30)||"referral",Math.max(0,Number(item.amount)||0),
        text(item.currency,8)||"NGN",text(item.status,24)||"pending",JSON.stringify(item.bankDetails||{}),
        text(item.createdAt,40)||new Date().toISOString(),text(item.updatedAt,40)||new Date().toISOString()).run();
  }
  // Mark complete only when every legacy read succeeded. A transient Firebase
  // outage won't block D1 Creator Studio or permanently skip an import retry.
  if (legacyResults.every(result => result.status === "fulfilled")) {
    await db.prepare("INSERT OR REPLACE INTO creator_studio_migrations (user_id,migrated_at) VALUES (?,?)")
      .bind(userId,new Date().toISOString()).run();
  }
}

function courseRow(row: any) {
  return { id: row.id, creatorId: row.creator_id, title: row.title, description: row.description,
    price: Number(row.price || 0), thumbnailUrl: row.thumbnail_url, videoUrl: row.video_url,
    lessons: safeJson(row.lessons_json, []), contentPostId: row.content_post_id,
    unlockPoints: row.unlock_points, category: row.category, level: row.level,
    status: row.status, createdAt: row.created_at, updatedAt: row.updated_at };
}
function creatorRow(row: any) {
  return { id: row.user_id, userId: row.user_id, displayName: row.display_name, username: row.username,
    status: row.status, channelBio: row.channel_bio, featuredTitle: row.featured_title,
    featuredDescription: row.featured_description, featuredImageUrl: row.featured_image_url,
    showCourses: row.show_courses === 1, showCommunity: row.show_community === 1,
    createdAt: row.created_at, updatedAt: row.updated_at };
}

export async function handleCreatorStudioRoute(request: Request, url: URL, rawEnv: Record<string, unknown>): Promise<Response | null> {
  const path = url.pathname;
  const isReferralRedirect = path.startsWith("/s/") && request.method === "GET";
  if (!path.startsWith("/api/commerce/creator/") && !isReferralRedirect) return null;
  const env = rawEnv as Env;
  const db = env.XORATV_XSERIES_DB;
  if (!db) return json({ ok: false, error: "Creator Studio database is unavailable." }, 503);
  try {
    await schema(db);
    // Public creator invitation links resolve from D1. Do not send /s/:token
    // through the legacy Firebase commerce resolver.
    if (isReferralRedirect) {
      const token = path.slice(3).split("/")[0];
      if (!/^[A-Za-z0-9_-]{10,80}$/.test(token)) return new Response("This invitation link is invalid.", { status: 404, headers: { "Cache-Control": "no-store" } });
      const link = await db.prepare("SELECT token,service,target_path FROM creator_promotion_links WHERE token = ? LIMIT 1").bind(token).first<any>();
      if (!link) return new Response("This invitation link could not be found or is no longer active.", { status: 404, headers: { "Cache-Control": "no-store" } });
      await db.prepare("UPDATE creator_promotion_links SET clicks = clicks + 1, updated_at = ? WHERE token = ?").bind(new Date().toISOString(), token).run();
      const destination = link.service === "data-reward"
        ? `/auth?mode=signup&ref=${encodeURIComponent(token)}`
        : (text(link.target_path, 2048) || "/");
      const response = new Response(null, { status: 302, headers: { Location: new URL(destination, url.origin).toString(), "Cache-Control": "no-store" } });
      if (link.service === "data-reward") response.headers.append("Set-Cookie", `xora_creator_referral=${encodeURIComponent(token)}; Path=/; Max-Age=315360000; HttpOnly; Secure; SameSite=Lax`);
      return response;
    }
    const userId = await getAuthenticatedUserId(request);
    if (!userId) return json({ ok: false, error: "Sign in to XoraTV to use Creator Studio." }, 401);
    await migrateLegacyCreatorData(db, userId);

    if (path === "/api/commerce/creator/register" && request.method === "POST") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const displayName = text(body.displayName, 80);
      const username = text(body.username, 24).replace(/^@/, "").toLowerCase();
      if (!displayName || !/^[a-z0-9_]{3,24}$/.test(username)) return json({ ok: false, error: "Enter a display name and a username using 3–24 letters, numbers or underscores." }, 400);
      const existing = await db.prepare("SELECT * FROM creator_channels WHERE user_id = ?").bind(userId).first<any>();
      if (existing) return json({ ok: true, creator: creatorRow(existing) });
      const collision = await db.prepare("SELECT user_id FROM creator_channels WHERE username = ?").bind(username).first();
      if (collision) return json({ ok: false, error: "That channel username is already taken." }, 409);
      const now = new Date().toISOString();
      await db.prepare("INSERT INTO creator_channels (user_id,display_name,username,status,created_at,updated_at) VALUES (?,?,?,'active',?,?)")
        .bind(userId, displayName, username, now, now).run();
      const creator = await db.prepare("SELECT * FROM creator_channels WHERE user_id = ?").bind(userId).first<any>();
      return json({ ok: true, creator: creatorRow(creator) }, 201);
    }

    if (path === "/api/commerce/creator/dashboard" && request.method === "GET") {
      const requested = url.searchParams.get("userId");
      if (requested && requested !== userId) return json({ ok: false, error: "You can only view your own creator dashboard." }, 403);
      const creator = await db.prepare("SELECT * FROM creator_channels WHERE user_id = ?").bind(userId).first<any>();
      const coursesResult = await db.prepare("SELECT * FROM creator_courses WHERE creator_id = ? AND status != 'archived' ORDER BY created_at DESC").bind(userId).all<any>();
      const linksResult = await db.prepare("SELECT * FROM creator_promotion_links WHERE creator_id = ? ORDER BY created_at DESC").bind(userId).all<any>();
      const payout = await db.prepare("SELECT account_name,account_number,bank_name,updated_at FROM creator_payout_details WHERE user_id = ?").bind(userId).first<any>();
      const requests = await db.prepare("SELECT * FROM creator_payout_requests WHERE creator_id = ? ORDER BY created_at DESC LIMIT 50").bind(userId).all<any>();
      const courses = coursesResult.results.map(courseRow);
      const links = linksResult.results.map((r: any) => ({ token:r.token, creatorId:r.creator_id, service:r.service, courseId:r.course_id, label:r.label, targetPath:r.target_path, clicks:r.clicks, createdAt:r.created_at, updatedAt:r.updated_at, path:"/s/"+r.token }));
      const payoutRequests = requests.results.map((r: any) => ({ id:r.id, creatorId:r.creator_id, payoutType:r.payout_type, amount:Number(r.amount), currency:r.currency, status:r.status, bankDetails:safeJson(r.bank_details_json,{}), createdAt:r.created_at, updatedAt:r.updated_at }));
      return json({ ok:true, dashboard:{ creator:creator?creatorRow(creator):null, stats:{followers:0,balance:0,totalSales:0,dataSales:0,commission:0}, courses, shorts:[], dataOrders:[], courseOrders:[], payout:payout?{userId,accountName:payout.account_name,accountNumber:payout.account_number,bankName:payout.bank_name,updatedAt:payout.updated_at}:null, payoutRequests, cpa:{approvedConversions:0,pendingCommission:0,payableCommission:0,paidCommission:0,minConversions:200,payoutEligible:false}, links, referralEarnings:{balance:0,pendingBalance:0,successfulReferrals:0,activeAudience:0,minimumWithdrawal:500,currency:"NGN",claims:[]}, referralTracking:{clicks:links.reduce((n:any,l:any)=>n+Number(l.clicks||0),0),pending:0,eligible:0,pendingMembers:[],eligibleMembers:[]} } });
    }

    const channel = await db.prepare("SELECT * FROM creator_channels WHERE user_id = ?").bind(userId).first<any>();
    if (path !== "/api/commerce/creator/register" && !channel) return json({ ok:false, error:"Create your X Channel first." }, 403);

    if (path === "/api/commerce/creator/customization" && request.method === "POST") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const values = [text(body.channelBio,280), text(body.featuredTitle,100), text(body.featuredDescription,240), body.showCourses === false ? 0 : 1, body.showCommunity === false ? 0 : 1, new Date().toISOString(), userId];
      await db.prepare("UPDATE creator_channels SET channel_bio=?,featured_title=?,featured_description=?,show_courses=?,show_community=?,updated_at=? WHERE user_id=?").bind(...values).run();
      const updated = await db.prepare("SELECT * FROM creator_channels WHERE user_id=?").bind(userId).first<any>();
      return json({ok:true,creator:creatorRow(updated)});
    }

    if (path === "/api/commerce/creator/featured-image" && request.method === "POST") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const imageUrl = text(body.featuredImageUrl,2048);
      if (!imageUrl || !/^https:\/\//i.test(imageUrl)) return json({ok:false,error:"A valid HTTPS featured image URL is required."},400);
      await db.prepare("UPDATE creator_channels SET featured_image_url=?,updated_at=? WHERE user_id=?").bind(imageUrl,new Date().toISOString(),userId).run();
      const updated = await db.prepare("SELECT * FROM creator_channels WHERE user_id=?").bind(userId).first<any>();
      return json({ok:true,creator:creatorRow(updated)});
    }

    if (path === "/api/commerce/creator/course" && request.method === "POST") {
      const body = await request.json().catch(() => ({})) as Record<string, any>;
      const title = text(body.title,120), description = text(body.description,500), thumbnailUrl = text(body.thumbnailUrl,2048);
      const lessons = Array.isArray(body.lessons) ? body.lessons.filter((l:any)=>text(l?.title,120)&&text(l?.videoUrl,2048)).slice(0,50).map((l:any,i:number)=>({title:text(l.title,120),videoUrl:text(l.videoUrl,2048),videoPublicId:text(l.videoPublicId,256)||null,order:i+1})) : [];
      if (!title || !description || !thumbnailUrl || lessons.length < 1) return json({ok:false,error:"Add a course title, description, thumbnail and at least one complete lesson."},400);
      const now = new Date().toISOString(), courseId = id("course");
      const price = Math.max(0,Number(body.price)||0);
      const unlockPoints = Math.max(1,Math.round(Number(body.unlockPoints)||Math.ceil(price/0.1)));
      await db.prepare("INSERT INTO creator_courses (id,creator_id,title,description,price,thumbnail_url,video_url,lessons_json,content_post_id,unlock_points,category,level,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'published',?,?)")
        .bind(courseId,userId,title,description,price,thumbnailUrl,text(body.videoUrl,2048)||null,JSON.stringify(lessons),text(body.contentPostId,128)||null,unlockPoints,text(body.category,50)||null,text(body.level,30)||"Beginner",now,now).run();
      const row = await db.prepare("SELECT * FROM creator_courses WHERE id=?").bind(courseId).first<any>();
      return json({ok:true,course:courseRow(row)},201);
    }

    if (path === "/api/commerce/creator/course" && request.method === "DELETE") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const courseId = text(body.courseId,128);
      const course = await db.prepare("SELECT id FROM creator_courses WHERE id=? AND creator_id=?").bind(courseId,userId).first();
      if (!course) return json({ok:false,error:"Course not found or not owned by this channel."},404);
      await db.prepare("DELETE FROM creator_promotion_links WHERE creator_id=? AND service='course' AND course_id=?").bind(userId,courseId).run();
      await db.prepare("DELETE FROM creator_courses WHERE id=? AND creator_id=?").bind(courseId,userId).run();
      return json({ok:true,result:{id:courseId,status:"deleted",promotionLinksRemoved:0,mediaDeleted:false}});
    }

    if (path === "/api/commerce/creator/payout" && request.method === "GET") {
      const row = await db.prepare("SELECT * FROM creator_payout_details WHERE user_id=?").bind(userId).first<any>();
      return json({ok:true,payout:row?{userId,accountName:row.account_name,accountNumber:row.account_number,bankName:row.bank_name,updatedAt:row.updated_at}:null});
    }
    if (path === "/api/commerce/creator/payout" && request.method === "POST") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const accountName=text(body.accountName,120), accountNumber=text(body.accountNumber,32).replace(/\D/g,""), bankName=text(body.bankName,120);
      if (!accountName || !/^\d{10}$/.test(accountNumber) || !bankName) return json({ok:false,error:"Enter the recipient account name, a valid 10-digit account number and bank."},400);
      const now=new Date().toISOString();
      await db.prepare("INSERT INTO creator_payout_details (user_id,account_name,account_number,bank_name,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET account_name=excluded.account_name,account_number=excluded.account_number,bank_name=excluded.bank_name,updated_at=excluded.updated_at")
        .bind(userId,accountName,accountNumber,bankName,now).run();
      return json({ok:true,payout:{userId,accountName,accountNumber,bankName,updatedAt:now}});
    }
    if (path === "/api/commerce/creator/payout-request" && request.method === "GET") {
      const rows=await db.prepare("SELECT * FROM creator_payout_requests WHERE creator_id=? ORDER BY created_at DESC").bind(userId).all<any>();
      return json({ok:true,requests:rows.results.map((r:any)=>({id:r.id,creatorId:r.creator_id,payoutType:r.payout_type,amount:Number(r.amount),currency:r.currency,status:r.status,bankDetails:safeJson(r.bank_details_json,{}),createdAt:r.created_at,updatedAt:r.updated_at}))});
    }
    if (path === "/api/commerce/creator/payout-request" && request.method === "POST") {
      return json({ok:false,error:"Creator payout requests are paused until verified earnings are migrated to Cloudflare."},409);
    }

    if (path === "/api/commerce/creator/data-reward-link" && request.method === "POST") {
      const service="data-reward", targetPath="/auth?mode=signup";
      const existing=await db.prepare("SELECT * FROM creator_promotion_links WHERE creator_id=? AND service=?").bind(userId,service).first<any>();
      if (existing) return json({ok:true,link:{token:existing.token,creatorId:userId,service,courseId:null,label:existing.label,targetPath:existing.target_path,clicks:existing.clicks,createdAt:existing.created_at,updatedAt:existing.updated_at}});
      const token=Array.from(crypto.getRandomValues(new Uint8Array(18)),b=>b.toString(16).padStart(2,"0")).join("");
      const now=new Date().toISOString();
      await db.prepare("INSERT INTO creator_promotion_links (token,creator_id,service,course_id,label,target_path,created_at,updated_at) VALUES (?,?,?,NULL,?,?,?,?)")
        .bind(token,userId,service,"Xora Data Rewards",targetPath,now,now).run();
      return json({ok:true,link:{token,creatorId:userId,service,courseId:null,label:"Xora Data Rewards",targetPath,clicks:0,createdAt:now,updatedAt:now}});
    }

    if (path === "/api/commerce/creator/promotion-link" && request.method === "POST") {
      const body=await request.json().catch(()=>({})) as Record<string,unknown>;
      const service=text(body.service,20);
      if (service!=="data" && service!=="course") return json({ok:false,error:"Invalid promotion type."},400);
      const courseId=service==="course"?text(body.courseId,128):"";
      if(service==="course" && !await db.prepare("SELECT id FROM creator_courses WHERE id=? AND creator_id=? AND status='published'").bind(courseId,userId).first()) return json({ok:false,error:"That published course was not found."},404);
      const existing=await db.prepare("SELECT * FROM creator_promotion_links WHERE creator_id=? AND service=? AND COALESCE(course_id,'')=?").bind(userId,service,courseId).first<any>();
      if(existing) return json({ok:true,link:{token:existing.token,creatorId:userId,service,courseId:existing.course_id,label:existing.label,targetPath:existing.target_path,clicks:existing.clicks,createdAt:existing.created_at,updatedAt:existing.updated_at}});
      const token=Array.from(crypto.getRandomValues(new Uint8Array(18)),b=>b.toString(16).padStart(2,"0")).join("");
      const label=service==="course"?(await db.prepare("SELECT title FROM creator_courses WHERE id=?").bind(courseId).first<any>()).title:"Xora Data Plans";
      const targetPath=service==="course"?"/learn?course="+encodeURIComponent(courseId):"/data";
      const now=new Date().toISOString();
      await db.prepare("INSERT INTO creator_promotion_links (token,creator_id,service,course_id,label,target_path,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(token,userId,service,courseId||null,label,targetPath,now,now).run();
      return json({ok:true,link:{token,creatorId:userId,service,courseId:courseId||null,label,targetPath,clicks:0,createdAt:now,updatedAt:now}});
    }
    return null;
  } catch (error) {
    console.error("[Creator Studio D1]",error);
    return json({ok:false,error:error instanceof Error?error.message:"Creator Studio request failed."},500);
  }
}
