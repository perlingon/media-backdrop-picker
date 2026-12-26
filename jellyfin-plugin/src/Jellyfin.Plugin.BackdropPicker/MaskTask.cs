using System.Text.Json;
using MediaBrowser.Model.Tasks;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker;

/// <summary>
/// Has the backend go through the library and make the masks and backgrounds that are missing or were made with
/// older rules, and follows it to the end. New titles get theirs right away (see UpdateListener).
/// </summary>
public class MaskTask : IScheduledTask
{
    private static readonly TimeSpan Poll = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan MaxSilence = TimeSpan.FromMinutes(5);
    private const int MaxRestarts = 5;
    private readonly PickerClient _client;
    private readonly ILogger<MaskTask> _logger;

    public MaskTask(PickerClient client, ILogger<MaskTask> logger)
    {
        _client = client;
        _logger = logger;
    }

    public string Name => "Generate masks and backgrounds";

    public string Key => "BackdropPickerMasks";

    public string Description => "Generates the smart masks and backgrounds that are missing or were made with older rules. The first run goes through the whole library and can take hours.";

    public string Category => Plugin.DisplayName;

    public IEnumerable<TaskTriggerInfo> GetDefaultTriggers()
    {
        // After the picking at 03:00
        yield return new TaskTriggerInfo { Type = TaskTriggerInfoType.DailyTrigger, TimeOfDayTicks = TimeSpan.FromHours(4).Ticks };
    }

    public async Task ExecuteAsync(IProgress<double> progress, CancellationToken cancellationToken)
    {
        if (!PickerClient.IsConfigured)
        {
            throw new InvalidOperationException(Plugin.DisplayName + ": set the backend URL and key first.");
        }

        var start = await _client.ApiAsync(HttpMethod.Post, "/api/masks/run", cancellationToken).ConfigureAwait(false);
        if (start is { } st && st.TryGetProperty("started", out var on) && on.ValueKind == JsonValueKind.False)
        {
            _logger.LogInformation("Masks are turned off in the backend (MASKS=0)");
            return;
        }

        try
        {
            await FollowAsync(progress, cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // The token is used up, and the backend would otherwise go on for hours
            try
            {
                await _client.ApiAsync(HttpMethod.Post, "/api/masks/stop", CancellationToken.None).ConfigureAwait(false);
            }
            catch (Exception e)
            {
                _logger.LogWarning("Masks: the backend could not be told to stop: {Message}", e.Message);
            }

            throw;
        }
    }

    private async Task FollowAsync(IProgress<double> progress, CancellationToken cancellationToken)
    {
        double? pass = null;
        var lost = false;
        var restarts = 0;
        var heard = DateTime.UtcNow;
        while (true)
        {
            JsonElement? answer = null;
            try
            {
                if (lost)
                {
                    await _client.ApiAsync(HttpMethod.Post, "/api/masks/run", cancellationToken).ConfigureAwait(false);
                    lost = false;
                    pass = null;
                }

                answer = await _client.ApiAsync(HttpMethod.Get, "/api/masks", cancellationToken).ConfigureAwait(false);
                heard = DateTime.UtcNow;
            }
            catch (Exception e) when (!cancellationToken.IsCancellationRequested)
            {
                _logger.LogWarning("Masks: status failed: {Message}", e.Message);
                if (DateTime.UtcNow - heard > MaxSilence)
                {
                    throw new InvalidOperationException("The backend stopped answering.", e);
                }
            }

            if (answer is { } a)
            {
                if (!a.TryGetProperty("pass", out var p))
                {
                    throw new InvalidOperationException("The backend is older than the plugin; update it.");
                }

                // Another pass, or none: the backend was started again (an update, say) and has forgotten this one.
                // What it had made is kept, so it is asked to go on with the rest
                if (p.ValueKind != JsonValueKind.Object || (pass is { } was && p.GetProperty("at").GetDouble() != was))
                {
                    if (++restarts > MaxRestarts)
                    {
                        throw new InvalidOperationException($"The backend has restarted {restarts} times; the rest is made at the next run.");
                    }

                    _logger.LogInformation("Masks: the backend was restarted; going on with what is left");
                    lost = true;
                    continue;
                }

                pass = p.GetProperty("at").GetDouble();
                int total = p.GetProperty("total").GetInt32(), done = p.GetProperty("done").GetInt32(), failed = p.GetProperty("failed").GetInt32();
                if (total > 0)
                {
                    progress.Report(done * 100.0 / total);
                }

                if (!p.GetProperty("running").GetBoolean())
                {
                    if (p.GetProperty("error").GetString() is { } error)
                    {
                        throw new InvalidOperationException("Masks: " + error);
                    }

                    if (total > 0 && failed == total)
                    {
                        throw new InvalidOperationException($"Masks: all {total} titles and seasons failed; see the backend's log.");
                    }

                    _logger.LogInformation("Masks: {Done} of {Total} titles and seasons gone through, {Failed} failed", done, total, failed);
                    progress.Report(100);
                    return;
                }
            }

            await Task.Delay(Poll, cancellationToken).ConfigureAwait(false);
        }
    }
}
