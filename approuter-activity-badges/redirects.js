'use strict';

function readConfig(env = process.env) {
  const origin = new URL(env.REDIRECT_ORIGIN || 'https://developers.sap.com');
  if (origin.protocol !== 'https:' || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('REDIRECT_ORIGIN must be an HTTPS origin without credentials, path, query, or fragment');
  }
  const status = Number(env.REDIRECT_STATUS || '302');
  if (![301, 302, 307, 308].includes(status)) {
    throw new Error('REDIRECT_STATUS must be 301, 302, 307, or 308');
  }
  return { origin: origin.origin, status };
}

function destinationPath(path) {
  if (path === '/' || /^\/(?:profile|showcaseBadges|showcaseBadgesGroups|activity)\/?$/.test(path)) {
    return '/community-profile-ui/';
  }
  if (/^\/profile\/[^/]+\/?$/.test(path)) {
    return path.replace(/^\/profile\//, '/community-profile-ui/');
  }
  if (/^\/(?:showcaseBadges|showcaseBadgesGroups|showcaseSingleBadge)\/[^/]+(?:\/.*)?$/.test(path) ||
      /^\/activity\/[^/]+\/?$/.test(path)) {
    return '/community' + path;
  }
  if (/^\/(?:khoros\/)?tags\/?$/.test(path)) return '/community/tags';
  if (/^\/khoros\/(?:boards|devtoberfestMembers)\/?$/.test(path) ||
      /^\/khoros\/(?:user|members|board|topics|thread|events|event|eventRegs|eventRegsRaw)\/[^/]+\/?$/.test(path) ||
      /^\/khoros\/messagePosters\/[^/]+\/[^/]+\/?$/.test(path)) {
    return '/community' + path;
  }
  if (/^\/(?:devtoberfest|devtoberfestContest)(?:\/[^/]+)?\/?$/.test(path)) {
    return '/devtoberfest/gameboard/';
  }
  if (/^\/selfie\/?$/.test(path)) return '/devtoberfest/selfie/';
  if (path === '/upload_selfie') return '/community/upload_selfie';
  if (path === '/favicon.ico') return path;
  return null;
}

function respond(req, res, status, message) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(req.method === 'HEAD' ? undefined : message + '\n');
}

function createRedirectHandler(config = readConfig()) {
  return function legacyBadgeRedirect(req, res, next) {
    const raw = req.url || '/';
    // Work with the raw request target to retain encoded badge IDs and query bytes.
    // Never resolve a request-supplied URL against the destination origin.
    if (!raw.startsWith('/') || raw.startsWith('//') || /[\\\r\n#]/.test(raw)) {
      return respond(req, res, 400, 'Invalid request target');
    }
    const queryAt = raw.indexOf('?');
    const path = queryAt < 0 ? raw : raw.slice(0, queryAt);
    const query = queryAt < 0 ? '' : raw.slice(queryAt);
    if (path === '/healthz') {
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.setHeader('Allow', 'GET, HEAD');
        return respond(req, res, 405, 'Method not allowed');
      }
      return respond(req, res, 200, 'ok');
    }
    // URL fragments never reach the server. A tiny browser bridge handles FLP hashes.
    if (/^\/flp\/?$/.test(path) || path === '/flp-redirect.js') return next();
    if (/^\/devtoberfest\/profile\/[^/]+\/?$/.test(path)) {
      res.statusCode = 410;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({
        error: 'LEGACY_CONTEST_RETIRED',
        message: 'Historical badge-based contest scores are retired; the current gameboard uses tutorial completions and the signed-in account.',
        gameboardUrl: config.origin + '/devtoberfest/gameboard/'
      }));
    }
    const target = destinationPath(path);
    if (!target) return respond(req, res, 404, 'No replacement for this legacy URL');
    const upload = path === '/upload_selfie';
    const allowed = upload ? ['POST'] : ['GET', 'HEAD'];
    if (!allowed.includes(req.method)) {
      res.setHeader('Allow', allowed.join(', '));
      return respond(req, res, 405, 'Method not allowed');
    }
    const permanent = [301, 308].includes(config.status);
    // A POST redirect must retain its multipart body and method.
    res.statusCode = upload ? (permanent ? 308 : 307) : config.status;
    res.setHeader('Location', config.origin + target + query);
    res.setHeader('Cache-Control', permanent ? 'public, max-age=300' : 'no-store');
    res.end();
  };
}

module.exports = { readConfig, destinationPath, createRedirectHandler };
