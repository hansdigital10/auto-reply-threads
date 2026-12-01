const { sanitizeThreadsText } = require('./threadsApi');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitter(ms) {
  return Math.round(ms * (0.7 + Math.random() * 0.6));
}

function matchRule(commentText, rules) {
  const text = String(commentText || '');
  const lower = text.toLowerCase();

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const keywords = Array.isArray(rule.keywords) ? rule.keywords : [];
    for (const kw of keywords) {
      const k = String(kw || '').trim();
      if (!k) continue;

      if (rule.matchType === 'exact') {
        if (lower.trim() === k.toLowerCase()) return rule;
      } else if (rule.matchType === 'regex') {
        try {
          const re = new RegExp(k, 'i');
          if (re.test(text)) return rule;
        } catch {
          // Ignore invalid regex patterns safely
        }
      } else {
        if (lower.includes(k.toLowerCase())) return rule;
      }
    }
  }
  return null;
}

class AutoReplyEngine {
  constructor(store, threadsApi, aiService, apifySearch = null, browserReply = null) {
    this.store = store;
    this.threadsApi = threadsApi;
    this.aiService = aiService;
    this.apifySearch = apifySearch;
    this.browserReply = browserReply;
    this.timer = null;
    this.isScanning = false;
    this.abortRequested = false;
    this.lastRunAt = null;
    this.lastSummary = null;
  }

  getStatus() {
    const settings = this.store.getSettings();
    return {
      workerActive: Boolean(this.timer),
      autoReplyEnabled: Boolean(settings.autoReplyEnabled),
      isScanning: this.isScanning,
      pollIntervalSeconds: settings.pollIntervalSeconds || 60,
      lastRunAt: this.lastRunAt,
      lastSummary: this.lastSummary,
      demoMode: this.threadsApi.isDemoMode(),
      dryRun: Boolean(settings.dryRun),
    };
  }

  start() {
    this.stop();
    const settings = this.store.getSettings();
    const intervalMs = Math.max(10, Number(settings.pollIntervalSeconds) || 60) * 1000;
    this.store.updateSettings({ autoReplyEnabled: true });
    this.timer = setInterval(() => {
      this.runOnce('scheduler').catch((err) => {
        this.store.addLog('error', 'SCHEDULER_ERROR', err.message);
      });
    }, intervalMs);
    this.store.addLog(
      'info',
      'WORKER_START',
      `Auto-reply worker aktif (cek setiap ${intervalMs / 1000} detik).`
    );
    return this.getStatus();
  }

  stop() {
    this.abortRequested = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.store.addLog('info', 'WORKER_STOP', 'Auto-reply worker dihentikan.');
    }
    this.store.updateSettings({ autoReplyEnabled: false });
    return this.getStatus();
  }

  restoreIfEnabled() {
    const settings = this.store.getSettings();
    if (settings.autoReplyEnabled) {
      this.start();
    }
  }

  async runOnce(trigger = 'manual') {
    if (this.isScanning) {
      return { skipped: true, reason: 'Scan sedang berjalan.' };
    }

    this.isScanning = true;
    this.abortRequested = false;
    const summary = {
      trigger,
      startedAt: new Date().toISOString(),
      threadsScanned: 0,
      commentsChecked: 0,
      replied: 0,
      skipped: 0,
      errors: 0,
      details: [],
    };

    try {
      const settings = this.store.getSettings();
      const rules = this.store.getRules();
      const maxReplies = Math.max(1, Number(settings.maxRepliesPerRun) || 10);
      const delayMs = Math.max(0, Number(settings.replyDelayMs) || 1500);
      const ownerUsername = (settings.threadsUsername || '').toLowerCase();

      const threads = await this.threadsApi.getUserThreads(10);
      summary.threadsScanned = threads.length;

      for (const thread of threads) {
        if (this.abortRequested || summary.replied >= maxReplies) break;

        let replies = [];
        try {
          replies = await this.threadsApi.getThreadReplies(thread.id);
        } catch (err) {
          summary.errors++;
          this.store.addLog(
            'error',
            'FETCH_REPLIES_ERROR',
            `Gagal mengambil komentar di thread ${thread.id}: ${err.message}`
          );
          continue;
        }

        for (const comment of replies) {
          if (this.abortRequested || summary.replied >= maxReplies) break;
          summary.commentsChecked++;

          if (!comment || !comment.id || !comment.text) {
            summary.skipped++;
            continue;
          }

          if (comment.hide_status === 'HIDDEN') {
            summary.skipped++;
            continue;
          }

          if (ownerUsername && String(comment.username || '').toLowerCase() === ownerUsername) {
            summary.skipped++;
            continue;
          }

          if (this.store.hasReplied(comment.id)) {
            summary.skipped++;
            continue;
          }

          const matchedRule = matchRule(comment.text, rules);
          if (!matchedRule && !settings.aiFallbackEnabled) {
            summary.skipped++;
            continue;
          }

          let replyText = '';
          let replySource = 'template';
          const ruleName = matchedRule ? matchedRule.name : 'AI Fallback';

          try {
            if (matchedRule && matchedRule.mode === 'template' && matchedRule.replyTemplate) {
              replyText = sanitizeThreadsText(
                matchedRule.replyTemplate.replace(/\{username\}/g, comment.username || 'kak')
              );
              replySource = 'template';
            } else {
              const aiRes = await this.aiService.generateReply({
                postText: thread.text,
                commentText: comment.text,
                commentUsername: comment.username,
                ruleTemplate: matchedRule ? matchedRule.replyTemplate : '',
                mode: 'ai',
              });
              replyText = aiRes.text;
              replySource = aiRes.source;
            }

            if (!replyText || replySource === 'ai-failed') {
              summary.skipped++;
              continue;
            }

            if (settings.dryRun) {
              summary.replied++;
              summary.details.push({
                commentId: comment.id,
                username: comment.username,
                commentText: comment.text,
                replyText,
                ruleName,
                dryRun: true,
              });
              this.store.addLog(
                'warning',
                'DRY_RUN_REPLY',
                `[DRY RUN] Akan membalas @${comment.username}: "${replyText}"`,
                { commentId: comment.id, ruleName, replySource }
              );
            } else {
              const published = await this.threadsApi.publishReply({
                replyToId: comment.id,
                text: replyText,
                threadId: thread.id,
              });

              this.store.markReplied({
                commentId: comment.id,
                threadId: thread.id,
                username: comment.username,
                commentText: comment.text,
                replyText,
                replyId: published.id,
                ruleName,
                mode: replySource,
                isDemo: Boolean(published.demo),
              });

              summary.replied++;
              summary.details.push({
                commentId: comment.id,
                username: comment.username,
                commentText: comment.text,
                replyText,
                replyId: published.id,
                ruleName,
              });

              this.store.addLog(
                'success',
                'AUTO_REPLY_SENT',
                `Membalas @${comment.username} (${ruleName}): "${replyText}"`,
                { commentId: comment.id, replyId: published.id, replySource }
              );

              if (delayMs > 0 && summary.replied < maxReplies) {
                await sleep(delayMs);
              }
            }
          } catch (err) {
            summary.errors++;
            this.store.addLog(
              'error',
              'AUTO_REPLY_ERROR',
              `Gagal membalas @${comment.username}: ${err.message}`,
              { commentId: comment.id }
            );
          }
        }
      }

      summary.finishedAt = new Date().toISOString();

      // Phase 2: Public Keyword Search Auto-Reply (Outreach to random people's posts)
      const quota = this.store.getOutreachQuota();
      if (settings.keywordSearchEnabled && !quota.enabled) {
        this.store.addLog(
          'info',
          'OUTREACH_DISABLED',
          'Outreach dilewati: batas outreach per hari untuk akun ini diset 0 (nonaktif).'
        );
      } else if (settings.keywordSearchEnabled && quota.remaining <= 0) {
        this.store.addLog(
          'warning',
          'OUTREACH_DAILY_LIMIT',
          `Outreach dilewati: batas harian tercapai (${quota.used}/${quota.limit} dalam 24 jam terakhir).`
        );
      } else if (settings.keywordSearchEnabled) {
        const searchRules = this.store.getSearchRules().filter((r) => r.enabled);
        const maxPublic = Math.max(
          1,
          Math.min(Number(settings.maxPublicRepliesPerRun) || 5, quota.remaining)
        );
        const outreachDelayMs = this.threadsApi.isDemoMode()
          ? delayMs
          : Math.max(delayMs, (Number(settings.outreachDelaySeconds) || 45) * 1000);
        let publicReplied = 0;

        for (const sRule of searchRules) {
          if (this.abortRequested || publicReplied >= maxPublic) break;
          const useChrome = Boolean(
            !this.threadsApi.isDemoMode() && this.browserReply && this.browserReply.getStatus().available
          );
          const useApify = Boolean(
            !useChrome && this.apifySearch && this.apifySearch.hasToken() && !this.threadsApi.isDemoMode()
          );
          const keywordBatches = useApify ? [sRule.keywords || []] : (sRule.keywords || []).map((k) => [k]);

          for (const kwBatch of keywordBatches) {
            if (this.abortRequested || publicReplied >= maxPublic || !kwBatch.length) break;
            const kwLabel = kwBatch.join(', ');
            let posts = [];
            try {
              if (useChrome) {
                posts = await this.browserReply.searchPosts({
                  query: kwBatch[0],
                  minPosts: Math.max(5, maxPublic),
                  maxPosts: 15,
                  searchDurationSec: 25,
                  indonesiaOnly: true,
                  maxAgeDays: 7,
                  sortBy: 'recent_engaging',
                });
              } else if (useApify) {
                posts = await this.apifySearch.searchPosts({
                  keywords: kwBatch,
                  maxPostsPerKeyword: 10,
                  matchMode: 'phrase',
                  sinceDays: 7,
                });
              } else {
                posts = await this.threadsApi.keywordSearch({
                  query: kwBatch[0],
                  searchType: settings.keywordSearchType || 'RECENT',
                  limit: 10,
                });
              }
            } catch (err) {
              summary.errors++;
              this.store.addLog(
                'warning',
                'KEYWORD_SEARCH_ERROR',
                `Pencarian publik "${kwLabel}" gagal: ${err.message}`
              );
              continue;
            }

            for (const post of posts) {
              if (this.abortRequested || publicReplied >= maxPublic) break;
              if (!post || !post.id || !post.text) continue;
              if (ownerUsername && String(post.username || '').toLowerCase() === ownerUsername) {
                continue;
              }
              if (this.store.hasReplied(post.id)) {
                continue;
              }
              if (this.store.wasOutreachedRecently(post.username)) {
                continue;
              }
              if (
                this.store.hasFailedOutreach(post.id) ||
                (post.permalink && this.store.hasFailedOutreach(post.permalink))
              ) {
                continue;
              }

              try {
                let replyText = '';
                let replySource = 'template';
                if (sRule.mode === 'template' && sRule.replyTemplate) {
                  replyText = sanitizeThreadsText(
                    sRule.replyTemplate.replace(/\{username\}/g, post.username || 'kak')
                  );
                } else {
                  const aiRes = await this.aiService.generateReply({
                    postText: post.text,
                    commentText: post.text,
                    commentUsername: post.username || 'kak',
                    ruleTemplate: sRule.replyTemplate || '',
                    isOutreach: true,
                    mode: 'ai',
                  });
                  replyText = aiRes.text;
                  replySource = aiRes.source;
                }

                if (!replyText || replySource === 'ai-failed') continue;

                if (settings.dryRun) {
                  publicReplied++;
                  summary.replied++;
                  this.store.addLog(
                    'warning',
                    'DRY_RUN_PUBLIC_REPLY',
                    `[DRY RUN] Akan membalas postingan @${post.username || 'publik'} (${kwLabel}): "${replyText}"`
                  );
                } else {
                  let published;
                  if (useChrome || useApify) {
                    if (!this.browserReply || !this.browserReply.getStatus().available) {
                      throw new Error('Google Chrome tidak ditemukan untuk mengirim balasan.');
                    }
                    published = await this.browserReply.replyToPost({
                      postUrl: post.permalink,
                      replyText,
                    });
                  } else {
                    published = await this.threadsApi.publishReply({
                      replyToId: post.id,
                      text: replyText,
                    });
                  }
                  this.store.markReplied({
                    commentId: post.id,
                    threadId: post.id,
                    username: post.username || 'publik',
                    commentText: post.text,
                    replyText,
                    replyId: published.id || `browser_${Date.now()}`,
                    ruleName: `Outreach: ${sRule.name}`,
                    mode: replySource,
                    isDemo: Boolean(published.demo),
                  });
                  publicReplied++;
                  summary.replied++;
                  summary.details.push({
                    commentId: post.id,
                    username: post.username || 'publik',
                    commentText: post.text,
                    replyText,
                    replyId: published.id || `browser_${Date.now()}`,
                    ruleName: `Outreach: ${sRule.name}`,
                  });
                  this.store.addLog(
                    'success',
                    'PUBLIC_AUTO_REPLY_SENT',
                    `Membalas postingan publik @${post.username || 'user'} (${kwLabel}): "${replyText}"`
                  );
                  if (outreachDelayMs > 0 && publicReplied < maxPublic) {
                    await sleep(jitter(outreachDelayMs));
                  }
                }
              } catch (err) {
                summary.errors++;
                this.store.markFailedOutreach({
                  key: post.permalink || post.id,
                  postId: post.id,
                  postUrl: post.permalink || '',
                  error: err.message,
                });
                this.store.addLog(
                  'error',
                  'PUBLIC_REPLY_ERROR',
                  `Gagal membalas postingan @${post.username || post.id} (ditandai skip): ${err.message}`
                );
              }
            }
          }
        }
      }

      summary.finishedAt = new Date().toISOString();
      this.lastRunAt = summary.finishedAt;
      this.lastSummary = summary;

      if (trigger === 'manual' || summary.replied > 0 || summary.errors > 0) {
        this.store.addLog(
          summary.errors > 0 ? 'warning' : 'info',
          'SCAN_COMPLETE',
          `Scan selesai (${trigger}): ${summary.threadsScanned} thread, ${summary.commentsChecked} komentar, ${summary.replied} dibalas, ${summary.skipped} dilewati, ${summary.errors} error.`
        );
      }

      return summary;
    } finally {
      this.isScanning = false;
    }
  }
}

module.exports = { AutoReplyEngine, matchRule };
