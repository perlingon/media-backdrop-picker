using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker.Api;

/// <summary>
/// Finished backdrops for clients: the picture mirrored, moved and masked, the mask itself, and the
/// blurred layers of the screen background. Any signed-in user may ask; the backend's key stays here.
/// Never waits for a picture to be made: a missing one gives 404 with a status, and is queued.
/// </summary>
[ApiController]
[Route("BackdropPicker")]
[Authorize]
public partial class MaskController : ControllerBase
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);
    private static readonly string[] PassedHeaders = { "Cache-Control", "ETag" };

    private readonly PickerClient _client;
    private readonly ILogger<MaskController> _logger;

    public MaskController(PickerClient client, ILogger<MaskController> logger)
    {
        _client = client;
        _logger = logger;
    }

    // Goes into the backend's address, so nothing but what tags and versions are made of
    [GeneratedRegex(@"^[A-Za-z0-9._-]{1,100}$")]
    private static partial Regex Plain();

    /// <summary>The tags of every finished backdrop, and which of them are mirrored.</summary>
    [HttpGet("Masks")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status503ServiceUnavailable)]
    public Task GetAll() => Pass("/plugin/masks");

    /// <summary>
    /// The recipe the screen backgrounds are baked with, for clients that bake one themselves when there is no
    /// finished one, so that there is a single recipe.
    /// </summary>
    [HttpGet("Recipe")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status503ServiceUnavailable)]
    public Task GetRecipe() => Pass("/plugin/recipe");

    /// <summary>The decisions for one backdrop, and what there is to fetch.</summary>
    /// <param name="itemId">The item that owns the picture.</param>
    /// <param name="tag">Jellyfin's tag for the backdrop.</param>
    [HttpGet("Mask/{itemId}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status503ServiceUnavailable)]
    public Task GetOne([FromRoute] Guid itemId, [FromQuery] string? tag) => Picture(itemId, string.Empty, tag, null, null);

    /// <summary>One of the pictures: image (WebP with alpha), mask (PNG), or a background layer by its name.</summary>
    /// <param name="itemId">The item that owns the picture.</param>
    /// <param name="what">image, mask or the name of a layer.</param>
    /// <param name="tag">Jellyfin's tag for the backdrop.</param>
    /// <param name="v">The version from <see cref="GetOne"/>; with it the answer may be kept for good.</param>
    /// <param name="width">For image: the width wanted. The nearest one that is at least as wide is sent.</param>
    [HttpGet("Mask/{itemId}/{what:regex(^[[a-z]]{{1,20}}$)}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status304NotModified)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status503ServiceUnavailable)]
    public Task GetPicture([FromRoute] Guid itemId, [FromRoute] string what, [FromQuery] string? tag, [FromQuery] string? v, [FromQuery] int? width)
        => Picture(itemId, "/" + what, tag, v, width);

    private Task Picture(Guid itemId, string what, string? tag, string? v, int? width)
    {
        if (tag is null || !Plain().IsMatch(tag) || (v is not null && !Plain().IsMatch(v)))
        {
            return Fail(StatusCodes.Status400BadRequest, "bad-request");
        }

        return Pass($"/plugin/mask/{itemId:N}{what}?tag={tag}" + (v is null ? string.Empty : $"&v={v}") + (width is null ? string.Empty : $"&width={width}"));
    }

    private async Task Pass(string path)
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

    private Task Fail(int code, string status)
    {
        Response.Clear();
        Response.StatusCode = code;
        Response.Headers.CacheControl = "no-store";
        return Response.WriteAsJsonAsync(new { status });
    }
}
