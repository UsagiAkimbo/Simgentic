using TMPro;
using UnityEngine;

/// <summary>
/// A dark plate behind a floating world-space label, sized to its text, so tags over agents'
/// heads read on any floor or wall colour. Uses a plain sprite: no extra material or shader.
/// </summary>
[RequireComponent(typeof(TextMeshPro))]
public class TagBackdrop : MonoBehaviour
{
    static Sprite plate;
    TextMeshPro text;
    SpriteRenderer back;

    public static void Attach(TextMeshPro label)
    {
        if (label != null && label.GetComponent<TagBackdrop>() == null) label.gameObject.AddComponent<TagBackdrop>();
    }

    void Awake()
    {
        text = GetComponent<TextMeshPro>();
        if (plate == null)
        {
            var tex = Texture2D.whiteTexture;
            plate = Sprite.Create(tex, new Rect(0, 0, tex.width, tex.height), new Vector2(0.5f, 0.5f), tex.width);
        }
        var go = new GameObject("Backdrop") { hideFlags = HideFlags.DontSave };
        go.transform.SetParent(transform, false);
        back = go.AddComponent<SpriteRenderer>();
        back.sprite = plate;
        back.color = new Color(0.04f, 0.055f, 0.10f, 0.86f);
        text.sortingOrder = 21;
        back.sortingOrder = 20;
    }

    void LateUpdate()
    {
        bool show = text.enabled && !string.IsNullOrEmpty(text.text);
        if (back.enabled != show) back.enabled = show;
        if (!show) return;
        var b = text.textBounds; // cached by TMP; no rebuild
        if (b.size.x <= 0.01f || b.size.x > 100f) { back.enabled = false; return; }
        back.transform.localPosition = new Vector3(b.center.x, b.center.y, 0.03f);
        back.transform.localScale = new Vector3(b.size.x + 0.30f, b.size.y + 0.16f, 1f);
    }
}
