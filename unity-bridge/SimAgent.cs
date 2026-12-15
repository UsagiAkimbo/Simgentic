using System.Collections.Generic;
using UnityEngine;

/// <summary>
/// One Sim in the world: an Agency agent at a desk, or a coworker in the Commerce district.
///
/// Holds the Sim's HUD profile, plays its animations (Animator states are named after the clips:
/// Idle, Walk, Talking, Thinking, Looking Around, Looking Behind, Weight Shift, Victory,
/// Disappointed; see SimgenticSimAssets) and walks it along a path. Behaviour lives elsewhere:
/// CoworkerSim drives coworkers; agents just cycle their idle pool.
///
/// World speed follows the household's autonomy setting (the Sims speed buttons):
/// pause freezes everyone, play is normal, fast runs at double speed.
/// </summary>
public class SimAgent : MonoBehaviour
{
    public enum Kind { Agent, Coworker }

    public Kind kind;
    public string simId;                  // coworker chat id, or "<floor>:<slot>" for agents
    public Animator animator;
    public Renderer body;
    public float headHeight = 0f;         // minimum height of the plumbob's base above the root (metres)
    public float walkSpeed = 2.4f;        // metres per second at play speed

    public SimProfile Profile { get; set; }

    /// <summary>Top of the head above the root in world metres (from the body's bounds), at least headHeight.</summary>
    public float HeadTop
    {
        get
        {
            float h = headHeight;
            if (body != null) h = Mathf.Max(h, body.bounds.max.y - transform.position.y);
            return h;
        }
    }
    public bool Walking => path.Count > 0;

    // ---- Autonomy (Sims speed) ------------------------------------------------------------------

    public enum Autonomy { Pause, Play, Fast }
    public static Autonomy Speed { get; private set; } = Autonomy.Play;
    /// <summary>Every enabled Sim. Object.FindObjectsByType can't see them: it skips objects with
    /// HideFlags.DontSave, which is how runtime Sims are spawned.</summary>
    public static readonly System.Collections.Generic.List<SimAgent> All = new System.Collections.Generic.List<SimAgent>();

    void OnDisable() => All.Remove(this);

    public static float WorldSpeed => Speed == Autonomy.Pause ? 0f : Speed == Autonomy.Fast ? 2f : 1f;
    public static event System.Action<Autonomy> SpeedChanged;

    public static void SetSpeed(Autonomy a)
    {
        if (a == Speed) return;
        Speed = a;
        SpeedChanged?.Invoke(a);
    }

    public static Autonomy ParseSpeed(string s) =>
        s == "pause" ? Autonomy.Pause : s == "fast" ? Autonomy.Fast : Autonomy.Play;
    public static string SpeedName(Autonomy a) => a == Autonomy.Pause ? "pause" : a == Autonomy.Fast ? "fast" : "play";

    // ---- Idle pool (agents) -----------------------------------------------------------------------

    public string[] idlePool = { "Idle", "Weight Shift", "Thinking", "Looking Around" };
    public bool cycleIdles = true;        // CoworkerSim turns this off and drives acts itself

    readonly List<Vector3> path = new List<Vector3>();
    System.Action onArrive;
    string act = "";
    float actTimer;
    float paceMultiplier = 1f;

    static readonly int BaseColorId = Shader.PropertyToID("_BaseColor");
    MaterialPropertyBlock mpb;

    void Awake()
    {
        if (animator == null) animator = GetComponentInChildren<Animator>();
        if (animator != null) animator.applyRootMotion = false;
        actTimer = Random.Range(0.5f, 4f);
    }

    void OnEnable()
    {
        if (!All.Contains(this)) All.Add(this);
        // Each Sim starts somewhere else in its clip so a crowd doesn't move in lockstep.
        if (animator != null && animator.runtimeAnimatorController != null)
        {
            act = "";
            Play(idlePool.Length > 0 ? idlePool[0] : "Idle", 0f);
            animator.Update(Random.Range(0f, 2f));
        }
    }

    public void Tint(Color c)
    {
        if (body == null) return;
        mpb ??= new MaterialPropertyBlock();
        mpb.SetColor(BaseColorId, c);
        body.SetPropertyBlock(mpb);
    }

    /// <summary>Cross-fade to an animation state (named after its clip).</summary>
    public void Play(string state, float fade = 0.25f)
    {
        if (animator == null || animator.runtimeAnimatorController == null || state == act) return;
        act = state;
        if (fade <= 0f) animator.Play(state, 0, 0f);
        else animator.CrossFadeInFixedTime(state, fade);
    }

    public string CurrentAct => act;

    public void SetPace(float multiplier) => paceMultiplier = Mathf.Clamp(multiplier, 0.5f, 2f);

    /// <summary>Walk through the points (world space), then call onArrive. With followHeights the
    /// Sim also follows the points' heights (out of the office onto the grass); otherwise y is kept.</summary>
    public void WalkPath(IList<Vector3> points, System.Action arrived = null, bool followHeights = false)
    {
        path.Clear();
        foreach (var p in points) path.Add(followHeights ? p : new Vector3(p.x, transform.position.y, p.z));
        onArrive = arrived;
        if (path.Count > 0) Play("Walk", 0.2f);
    }

    public void StopWalking()
    {
        path.Clear();
        onArrive = null;
    }

    public void Face(Vector3 worldPoint)
    {
        var d = worldPoint - transform.position; d.y = 0f;
        if (d.sqrMagnitude > 0.01f) transform.rotation = Quaternion.LookRotation(d);
    }

    void Update()
    {
        float speed = WorldSpeed;
        if (animator != null) animator.speed = speed;
        if (speed <= 0f) return;
        float dt = Time.deltaTime * speed;

        if (path.Count > 0)
        {
            var target = path[0];
            var pos = transform.position;
            var to = target - pos; to.y = 0f;
            float step = walkSpeed * paceMultiplier * dt;
            if (to.magnitude <= step)
            {
                transform.position = target;
                path.RemoveAt(0);
                if (path.Count == 0)
                {
                    Play("Idle");
                    var cb = onArrive; onArrive = null;
                    cb?.Invoke();
                }
            }
            else
            {
                var next = pos + to.normalized * step;
                next.y = Mathf.Lerp(pos.y, target.y, step / Mathf.Max(step, to.magnitude));
                transform.position = next;
                var look = Quaternion.LookRotation(to);
                transform.rotation = Quaternion.Slerp(transform.rotation, look, 1f - Mathf.Exp(-10f * dt));
            }
            return;
        }

        if (!cycleIdles || idlePool.Length == 0) return;
        actTimer -= dt;
        if (actTimer <= 0f)
        {
            Play(idlePool[Random.Range(0, idlePool.Length)]);
            actTimer = Random.Range(4f, 9f);
        }
    }
}
