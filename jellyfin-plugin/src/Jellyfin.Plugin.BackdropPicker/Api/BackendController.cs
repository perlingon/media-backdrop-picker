using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker.Api;

/// <summary>What the controllers that hand out the backend's pictures have in common.</summary>
public abstract partial class BackendController : ControllerBase
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);
    private static readonly string[] PassedHeaders = { "Cache-Control", "ETag" };

    private readonly PickerClient _client;
    private readonly ILogger _logger;

    protected BackendController(PickerClient client, ILogger logger)
    {
        _client = client;
        _logger = logger;
    }

    [GeneratedRegex(@"^[A-Za-z0-9._-]{1,100}$")]
    private static partial Regex Plain();

    /// <summary>For what goes into the backend's address: nothing but what tags and versions are made of.</summary>
    /// <param name="value">What the client sent.</param>
    /// <returns>Whether it can be used.</returns>
    protected static bool IsPlain(string value) => Plain().IsMatch(value);

        /// <summary>Sends on what the backend answers at that address.</summary>
    /// <param name="path">The address, with nothing in it that has not been checked.</param>
    protected async Task Pass(string path)
    {
        if (!PickerClient.IsConfigured)
        {
            await Fail(StatusCodes.Status503ServiceUnavailable, "not-configured").ConfigureAwait(false);
            return;
        }

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(HttpContext.RequestAborted);
        cts.CancelAfter(Timeout);
        try
        {
            using var req = _client.Request(HttpMethod.Get, path);
            using var upstream = await _client.Http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token).ConfigureAwait(false);
            var status = (int)upstream.StatusCode;
            if (status is not (StatusCodes.Status200OK or StatusCodes.Status400BadRequest or StatusCodes.Status404NotFound))
            {
                // A wrong key must not look like the client's own sign-in being refused
                _logger.LogWarning("Backdrop picker: {Path} answered {Status}", path, status);
                await Fail(StatusCodes.Status503ServiceUnavailable, "backend-error").ConfigureAwait(false);
                return;
            }

            foreach (var h in PassedHeaders)
            {
                if (upstream.Headers.TryGetValues(h, out var values))
                {
                    Response.Headers[h] = values.ToArray();
                }
            }

            if (status == StatusCodes.Status200OK && upstream.Headers.ETag is { } etag && Request.Headers.IfNoneMatch.Contains(etag.ToString()))
            {
                Response.StatusCode = StatusCodes.Status304NotModified;
                return;
            }

            Response.StatusCode = status;
            Response.ContentType = upstream.Content.Headers.ContentType?.ToString();
            Response.ContentLength = upstream.Content.Headers.ContentLength;
            await upstream.Content.CopyToAsync(Response.Body, cts.Token).ConfigureAwait(false);
        }
        catch (Exception e) when (!HttpContext.RequestAborted.IsCancellationRequested)
        {
            _logger.LogWarning("Backdrop picker: {Path} failed: {Message}", path, e.Message);
            if (!Response.HasStarted)
            {
                await Fail(StatusCodes.Status503ServiceUnavailable, "backend-down").ConfigureAwait(false);
            }
            else
            {
                HttpContext.Abort();
            }
        }
        catch (OperationCanceledException)
        {
            // The client went away
        }
    }

    protected Task Fail(int code, string status)
    {
        Response.Clear();
        Response.StatusCode = code;
        Response.Headers.CacheControl = "no-store";
        return Response.WriteAsJsonAsync(new { status });
    }
}
