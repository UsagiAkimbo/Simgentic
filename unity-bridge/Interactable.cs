using UnityEngine;

/// <summary>
/// Stage 1: something in an office the user can tap. objectId matches templates/objects.json
/// (inbox, outbox, computer, telephone, file-box, notepad, nameplate, whiteboard, meeting-room,
/// file-room, photocopier, elevator, break-room). Desk objects also name the roster slot they
/// belong to (lead, researcher, specialist, specialist2, reviewer, archivist).
/// CityNavigator raycasts for these in floor mode and shows what they hold.
/// </summary>
public class Interactable : MonoBehaviour
{
    public string objectId;
    public string slot;
}
