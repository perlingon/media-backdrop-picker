using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker.Api;

/// <summary>
/// Serves the picker's own UI inside Jellyfin: the dashboard page shows it in an iframe, and every
/// request the UI makes (index.html, /api, /img, /poster) is passed on to the backend with the key.
/// The browser never talks to the backend directly.
/// </summary>
/// <remarks>
/// An iframe can't send Jellyfin's Authorization header, so an admin first asks for a session
/// (normal Jellyfin auth) and gets a random token that is part of the UI's path. Requests under
/// that path need only the token.
/// </remarks>
[ApiController]
[Route("BackdropPicker/Ui")]
public partial class UiController : ControllerBase
{
    private static readonly TimeSpan SessionLifetime = TimeSpan.FromHours(12);
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromMinutes(5);
    private static readonly ConcurrentDictionary<string, DateTime> Sessions = new();

    private static readonly string[] PassedResponseHeaders = { "Cache-Control", "ETag", "Last-Modified", "Expires" };

    private readonly PickerClient _client;
    private readonly ILogger<UiController> _logger;

    public UiController(PickerClient client, ILogger<UiController> logger)
    {
        _client = client;
        _logger = logger;
    }

    // Only the UI's own paths: "" (index.html), api/…, img/…, poster/…. Never /plugin/*.
    [GeneratedRegex(@"^(|api/[A-Za-z0-9/_-]+|img/[0-9a-f]+(/\d+)?|poster/[0-9a-f]+)$")]
    private static partial Regex AllowedPath();

    /// <summary>Start a UI session for an admin. Returns the path the iframe should open.</summary>
    [HttpPost("Session")]
    [Authorize(Policy = "RequiresElevation")]
    public ActionResult NewSession()
    {
        var now = DateTime.UtcNow;
        foreach (var (k, exp) in Sessions)
        {
            if (exp < now)
            {
                Sessions.TryRemove(k, out _);
            }
        }

        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
        Sessions[token] = now + SessionLifetime;
        return Ok(new { path = $"BackdropPicker/Ui/{token}/", configured = PickerClient.IsConfigured });
    }

    [AcceptVerbs("GET", "POST", "DELETE")]
    [Route("{token}/{**rest}")]
    [AllowAnonymous]
    public async Task Proxy(string token, string? rest)
    {
        rest ??= string.Empty;
        var res = HttpContext.Response;
        var api = rest.StartsWith("api/", StringComparison.Ordinal);
        if (!Sessions.TryGetValue(token, out var exp) || exp < DateTime.UtcNow)
        {
            await Plain(res, StatusCodes.Status401Unauthorized, "Sessionen har gått ut. Ladda om sidan i Jellyfin.", api).ConfigureAwait(false);
            return;
        }

        // Relative URLs in index.html need the trailing slash.
        if (rest.Length == 0 && !Request.Path.Value!.EndsWith('/'))
        {
            res.Redirect(Request.PathBase + Request.Path + "/" + Request.QueryString);
            return;
        }

        if (!AllowedPath().IsMatch(rest))
        {
            await Plain(res, StatusCodes.Status404NotFound, "Okänd sökväg.", api).ConfigureAwait(false);
            return;
        }

        if (!PickerClient.IsConfigured)
        {
            await Plain(res, StatusCodes.Status503ServiceUnavailable, "Ange backend-URL och nyckel i pluginens inställningar.", api).ConfigureAwait(false);
            return;
        }

        var method = new HttpMethod(Request.Method);
        using var req = _client.Request(method, "/" + rest + Request.QueryString);
        if (method != HttpMethod.Get)
        {
            using var ms = new MemoryStream();
            await Request.Body.CopyToAsync(ms, HttpContext.RequestAborted).ConfigureAwait(false);
            req.Content = new ByteArrayContent(ms.ToArray());
            req.Content.Headers.TryAddWithoutValidation("Content-Type", Request.ContentType ?? "application/json");
        }

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(HttpContext.RequestAborted);
        cts.CancelAfter(RequestTimeout);
        HttpResponseMessage upstream;
        try
        {
            upstream = await _client.Http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token).ConfigureAwait(false);
        }
        catch (Exception e) when (!HttpContext.RequestAborted.IsCancellationRequested)
        {
            _logger.LogWarning("Backdrop picker UI: /{Path} failed: {Message}", rest, e.Message);
            await Plain(res, StatusCodes.Status502BadGateway, "backdrop-picker svarar inte: " + e.Message, api).ConfigureAwait(false);
            return;
        }

        using (upstream)
        {
            res.StatusCode = (int)upstream.StatusCode;
            if (upstream.Content.Headers.ContentType is { } ct)
            {
                res.ContentType = ct.ToString();
            }

            foreach (var h in PassedResponseHeaders)
            {
                if (upstream.Headers.TryGetValues(h, out var v) || upstream.Content.Headers.TryGetValues(h, out v))
                {
                    res.Headers[h] = v.ToArray();
                }
            }

            // The token is in the path: don't leak it to TMDB/Fanart through Referer.
            res.Headers["Referrer-Policy"] = "no-referrer";
            res.Headers["X-Content-Type-Options"] = "nosniff";
            try
            {
                await upstream.Content.CopyToAsync(res.Body, cts.Token).ConfigureAwait(false);
            }
            catch (Exception e) when (!HttpContext.RequestAborted.IsCancellationRequested)
            {
                _logger.LogWarning("Backdrop picker UI: /{Path} broke off: {Message}", rest, e.Message);
            }
        }
    }

    private static Task Plain(HttpResponse res, int status, string message, bool json = false)
    {
        res.StatusCode = status;
        res.Headers["Cache-Control"] = "no-store";
        if (json)
        {
            res.ContentType = "application/json";
            return res.WriteAsync(System.Text.Json.JsonSerializer.Serialize(new { error = message }));
        }

        res.ContentType = "text/plain; charset=utf-8";
        return res.WriteAsync(message);
    }
}
