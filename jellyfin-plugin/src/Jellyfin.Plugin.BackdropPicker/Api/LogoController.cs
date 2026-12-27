using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker.Api;

/// <summary>
/// The logos of a film or a show, up to three: main (the one in Jellyfin, may have colours), and two in one tone for small
/// sizes and for baking into pictures: dark (for dark backgrounds) and light (for light ones). Any signed-in user may ask.
/// </summary>
[ApiController]
[Route("BackdropPicker")]
[Authorize]
public class LogoController : BackendController
{
    public LogoController(PickerClient client, ILogger<LogoController> logger)
        : base(client, logger)
    {
    }

    /// <summary>Which of the three there are, with their versions.</summary>
    /// <param name="itemId">The film or the show.</param>
    [HttpGet("Logo/{itemId}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status503ServiceUnavailable)]
    public Task GetAll([FromRoute] Guid itemId) => Pass($"/plugin/logo/{itemId:N}");

    /// <summary>One of the logos.</summary>
    /// <param name="itemId">The film or the show.</param>
    /// <param name="what">main, dark or light.</param>
    /// <param name="v">The version from <see cref="GetAll"/>; with it the answer may be kept for good.</param>
    [HttpGet("Logo/{itemId}/{what:regex(^(main|dark|light)$)}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status304NotModified)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status503ServiceUnavailable)]
    public Task GetPicture([FromRoute] Guid itemId, [FromRoute] string what, [FromQuery] string? v)
        => v is null || IsPlain(v) ? Pass($"/plugin/logo/{itemId:N}/{what}" + (v is null ? string.Empty : $"?v={v}")) : Fail(StatusCodes.Status400BadRequest, "bad-request");
}
