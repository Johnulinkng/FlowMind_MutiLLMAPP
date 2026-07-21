"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowsOutSimple,
  CaretRight,
  CheckCircle,
  ClipboardText,
  Database,
  Envelope,
  FileText,
  FlowArrow,
  GlobeHemisphereWest,
  LockKey,
  Pause,
  Play,
  Scales,
  SealCheck,
  Shield,
  SignIn,
  Sparkle,
  Translate,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import { AnimatedBeam } from "@/components/ui/animated-beam";
import { BorderBeam } from "@/components/ui/border-beam";
import { AnimatedGridPattern } from "@/components/ui/animated-grid-pattern";
import { cn } from "@/lib/utils";

const appLoginUrl = "/workbench/login?next=/workbench";

const NAV_LINKS = [
  { href: "#about", label: "理念" },
  { href: "#method", label: "架构" },
  { href: "#demo", label: "实践" },
  { href: "#trust", label: "合规" },
];

const METHOD_STEPS = [
  {
    icon: <FileText size={22} weight="duotone" />,
    title: "统一任务入口",
    sub: "文档、偏好与交付标准一次收拢",
    body: "企业任务往往因上下文分散而低效。FlowMind 将文件资料、专业偏好、质量要求与格式规范整合至单一入口，消除信息搬运带来的损耗。",
  },
  {
    icon: <FlowArrow size={22} weight="duotone" />,
    title: "结构化拆解",
    sub: "复杂任务分解为可审计的责任节点",
    body: "系统依据任务属性，自动规划起草、翻译、审查、整合等执行链路。每个节点职责明确，过程记录可查，支持事后溯源与合规复核。",
  },
  {
    icon: <UsersThree size={22} weight="duotone" />,
    title: "多模型协同",
    sub: "不同角色由最适配的模型承担",
    body: "FlowMind 根据任务性质动态调度多个 AI 模型，将调查、整合、生成与判断分配至各自最擅长的执行层，结果在汇聚前完成交叉验证。",
  },
  {
    icon: <SealCheck size={22} weight="duotone" />,
    title: "可交付的最终成果",
    sub: "输出直接进入企业审批与归档流程",
    body: "交付物携带审查留痕、术语一致性标注及可追溯依据，符合企业内部合规流程要求，可直接进入现有审批与文档管理体系。",
  },
];

const DEMO_CASES = [
  {
    icon: <Translate size={20} weight="duotone" />,
    title: "大规模专利翻译",
    badge: "实机演示",
    tagline: "术语全程一致，长文档不再前后打架",
    before: "人工拆分长文档、分批提问、逐段校对术语，周期长且一致性难以保证。",
    after: "整卷提交，术语库贯穿全程，多模型并行处理并交叉校验，交付周期大幅缩短。",
    video: "/translation.mp4",
    posterLabel: "专利翻译工作流",
    posterSub: "多模型并行 · 术语一致性保障",
  },
  {
    icon: <ClipboardText size={20} weight="duotone" />,
    title: "OA 答复批量生成",
    badge: "实机演示",
    tagline: "多角色起草与审查，非单一模型一次生成",
    before: "逐条复制审查意见，针对每一项逐一拟稿，律师精力消耗在重复性结构上。",
    after: "意见导入后自动拆解，各模型分工起草（策略/论证/权利要求修改/整合），律师仅需审核最终文本。",
    video: "/oa-reply.mp4",
    posterLabel: "OA 答复工作流",
    posterSub: "多角色分工 · 专利答复协作",
  },
  {
    icon: <Sparkle size={20} weight="duotone" />,
    title: "偏好的持久生效",
    badge: "功能说明",
    tagline: "格式与语气偏好不用每次对话重复交代",
    before: "AI 工具不记忆上下文，每次任务均需重新说明风格、术语规范与格式要求。",
    after: "偏好一次录入，FlowMind 在所有后续任务中自动应用，输出质量持续稳定。",
    video: null,
    posterLabel: "偏好持久化",
    posterSub: "设置一次，全流程自动应用",
  },
];

const TRUST_ITEMS = [
  {
    icon: <Database size={22} weight="duotone" />,
    title: "数据不参与模型训练",
    body: "用户业务数据仅服务于当前任务执行，不进入任何模型训练或第三方数据共享链路。",
  },
  {
    icon: <LockKey size={22} weight="duotone" />,
    title: "支持私有化部署",
    body: "FlowMind 可部署于企业自有基础设施，满足数据不出境、网络隔离等合规要求。",
  },
  {
    icon: <GlobeHemisphereWest size={22} weight="duotone" />,
    title: "区域与合规可配置",
    body: "服务区域、日志留存策略与访问边界均可按业务合规需求定制化配置。",
  },
  {
    icon: <Shield size={22} weight="duotone" />,
    title: "全链路审计留痕",
    body: "关键决策节点、工具调用记录与生成依据全部可回溯，支持内外部合规审查。",
  },
];

const BEFORE_ITEMS = [
  "上下文依赖人工反复搬运",
  "提示词设计影响最终质量",
  "结果零散分布于多个对话",
  "无留痕依据，难以复核",
];

const AFTER_ITEMS = [
  "任务一次提交，系统自动规划",
  "多模型分工，质量内建于流程",
  "成果结构化汇聚，直接可用",
  "全程记录，支持合规审计",
];

/* ─── Nav ─────────────────────────────────────────────────────────────────── */
function Nav() {
  const [active, setActive] = useState("about");
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 60);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target.id);
        }
      },
      { rootMargin: "-38% 0px -54% 0px", threshold: 0.01 }
    );
    NAV_LINKS.forEach(({ href }) => {
      const el = document.querySelector(href);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, []);

  return (
    <header className={`site-nav ${scrolled ? "is-scrolled" : ""}`} aria-label="FlowMind 导航">
      <div className="nav-shell">
        <a href={appLoginUrl} className="brand-link">
          <span className="brand-mark">FM</span>
          <span className="brand-copy">
            <span>FlowMind</span>
            <small>企业 AI 工作流</small>
          </span>
        </a>

        <nav className="nav-links" aria-label="主导航">
          {NAV_LINKS.map(({ href, label }) => (
            <a key={href} href={href} className={active === href.slice(1) ? "is-active" : ""}>
              {label}
            </a>
          ))}
        </nav>

        <a href={appLoginUrl} className="login-pill">
          <span>进入平台</span>
          <SignIn size={15} weight="bold" />
        </a>
      </div>
    </header>
  );
}

/* ─── Reveal ──────────────────────────────────────────────────────────────── */
function Reveal({ children, delay = 0, className = "" }: {
  children: React.ReactNode;
  delay?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) { setVisible(true); observer.disconnect(); }
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={`reveal ${visible ? "is-visible" : ""} ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}

/* ─── Animated Pipeline (AnimatedBeam-powered) ───────────────────────────── */
function AnimatedPipeline() {
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLDivElement>(null);
  const stage1Ref = useRef<HTMLDivElement>(null);
  const stage2Ref = useRef<HTMLDivElement>(null);
  const stage3Ref = useRef<HTMLDivElement>(null);
  const stage4Ref = useRef<HTMLDivElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);

  const stages = [
    { ref: inputRef, label: "文档输入", num: "01" },
    { ref: stage1Ref, label: "任务拆解", num: "02" },
    { ref: stage2Ref, label: "多模型协同", num: "03" },
    { ref: stage3Ref, label: "交叉验证", num: "04" },
    { ref: stage4Ref, label: "成果交付", num: "05" },
  ];

  return (
    <div
      ref={containerRef as React.RefObject<HTMLDivElement>}
      className="workflow-pipeline"
      aria-label="工作流预览"
      style={{ position: "relative", minHeight: 100 }}
    >
      {/* Beam connections */}
      <AnimatedBeam
        containerRef={containerRef as React.RefObject<HTMLElement>}
        fromRef={inputRef as React.RefObject<HTMLElement>}
        toRef={stage1Ref as React.RefObject<HTMLElement>}
        gradientStartColor="#e8a857"
        gradientStopColor="#f5c87a"
        pathColor="rgba(232,168,87,0.15)"
        duration={4}
        delay={0}
        pathWidth={1.5}
      />
      <AnimatedBeam
        containerRef={containerRef as React.RefObject<HTMLElement>}
        fromRef={stage1Ref as React.RefObject<HTMLElement>}
        toRef={stage2Ref as React.RefObject<HTMLElement>}
        gradientStartColor="#e8a857"
        gradientStopColor="#52a088"
        pathColor="rgba(232,168,87,0.15)"
        duration={4}
        delay={0.8}
        pathWidth={1.5}
      />
      <AnimatedBeam
        containerRef={containerRef as React.RefObject<HTMLElement>}
        fromRef={stage2Ref as React.RefObject<HTMLElement>}
        toRef={stage3Ref as React.RefObject<HTMLElement>}
        gradientStartColor="#52a088"
        gradientStopColor="#8b7cf6"
        pathColor="rgba(232,168,87,0.15)"
        duration={4}
        delay={1.6}
        pathWidth={1.5}
      />
      <AnimatedBeam
        containerRef={containerRef as React.RefObject<HTMLElement>}
        fromRef={stage3Ref as React.RefObject<HTMLElement>}
        toRef={stage4Ref as React.RefObject<HTMLElement>}
        gradientStartColor="#8b7cf6"
        gradientStopColor="#e8a857"
        pathColor="rgba(232,168,87,0.15)"
        duration={4}
        delay={2.4}
        pathWidth={1.5}
      />
      <AnimatedBeam
        containerRef={containerRef as React.RefObject<HTMLElement>}
        fromRef={stage4Ref as React.RefObject<HTMLElement>}
        toRef={outputRef as React.RefObject<HTMLElement>}
        gradientStartColor="#e8a857"
        gradientStopColor="#f5c87a"
        pathColor="rgba(232,168,87,0.15)"
        duration={4}
        delay={3.2}
        pathWidth={1.5}
      />

      <div className="pipeline-stages">
        {stages.map(({ ref, label, num }) => (
          <div className="pipeline-node" key={label} ref={ref}>
            <div className="node-number">{num}</div>
            <strong>{label}</strong>
          </div>
        ))}
        {/* Hidden output node for final beam target */}
        <div ref={outputRef} style={{ position: "absolute", right: 0, top: "50%", width: 1, height: 1 }} />
      </div>
    </div>
  );
}

/* ─── Hero ────────────────────────────────────────────────────────────────── */
function Hero() {
  return (
    <section className="hero-section" data-theme="dark">
      <video
        className="hero-bg-video"
        src="/scales.mp4"
        autoPlay
        muted
        loop
        playsInline
        preload="metadata"
      />
      <div className="hero-scrim" />

      {/* Ambient orbs */}
      <div className="hero-orb hero-orb-1" />
      <div className="hero-orb hero-orb-2" />
      <div className="hero-orb hero-orb-3" />

      <div className="container hero-grid">
        <div className="hero-copy">
          <div className="hero-category">
            <span className="hero-badge-dot" />
            <span className="hero-category-tag">企业级 AI 工作流平台</span>
          </div>
          <h1>
            超越问答，<br />
            <em>构建可信的</em><br />
            AI 协作体系
          </h1>
          <p>
            FlowMind 以多模型编排为核心，将文档密集型企业工作流转化为
            可拆解、可审查、可追溯的交付系统。专业知识保留在您的团队，
            AI 承担结构性协作。
          </p>
          <div className="hero-actions">
            <a href={appLoginUrl} className="button-primary">
              <span>进入平台</span>
              <span className="button-icon">
                <ArrowRight size={16} weight="bold" />
              </span>
            </a>
            <a href="#demo" className="button-ghost-hero">
              <Play size={14} weight="fill" />
              查看实机演示
            </a>
          </div>

          <div className="hero-social-proof">
            <div className="hero-sp-item">
              <strong>法律 IP</strong>
              <span>首个落地行业</span>
            </div>
            <div className="hero-sp-divider" />
            <div className="hero-sp-item">
              <strong>多模型</strong>
              <span>角色分工协作</span>
            </div>
            <div className="hero-sp-divider" />
            <div className="hero-sp-item">
              <strong>全链路</strong>
              <span>审计留痕</span>
            </div>
          </div>
        </div>

        <div className="hero-visual">
          <div className="hero-panel">
            <div className="panel-header">
              <div className="panel-header-left">
                <div className="panel-dots">
                  <span /><span /><span />
                </div>
                <span className="panel-title">flowmind.run / workflow</span>
              </div>
              <div className="panel-badge">
                <div className="badge-dot" />
                <span>执行中</span>
              </div>
            </div>
            <AnimatedPipeline />
            <div className="hero-stats">
              <div className="hero-stat">
                <strong>多模型分工</strong>
                <span>调查、生成、审查各自最优</span>
              </div>
              <div className="hero-stat">
                <strong>全程可留痕</strong>
                <span>节点记录支持合规复核</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="hero-scroll-hint">
        <div className="scroll-mouse">
          <div className="scroll-wheel" />
        </div>
      </div>
    </section>
  );
}

/* ─── About ───────────────────────────────────────────────────────────────── */
function About() {
  return (
    <section id="about" className="section about-section" data-theme="light">
      <div className="container">
        <div className="about-layout">
          <Reveal>
            <div className="about-left">
              <div className="section-label">
                <div className="section-label-line" />
                我们的判断
              </div>
              <h2>AI 的真正价值，<br />在于能否<em>替代流程</em>，<br />而非辅助搜索。</h2>
            </div>
          </Reveal>

          <div className="about-right">
            <Reveal delay={80}>
              <p>
                大多数企业对 AI 的使用，仍停留在<strong>对话式问答</strong>——打开窗口、粘贴内容、等待回答、复制结果，再由人工修补质量差距。工具快了，流程没有变。
              </p>
            </Reveal>
            <Reveal delay={160}>
              <p>
                FlowMind 的核心判断是：<strong>AI 应当作为工作系统的一部分运行</strong>，而非外挂的助手。这意味着任务拆解、角色分工、质量校验与成果归档，都应在系统内部完成——而不是依赖人工反复介入。
              </p>
            </Reveal>
            <Reveal delay={240}>
              <p>
                我们从法律 IP 领域起步，因为它的要求是最严格的：长文档、专业术语、强合规、多角色协作。在此验证的底座，同样适用于财税、合规、研究报告等一切文档密集型专业工作。
              </p>
            </Reveal>
          </div>
        </div>

        {/* Comparison Board */}
        <Reveal>
          <div className="comparison-wrapper">
            <div className="comparison-frame">
              <div className="comparison-side is-before">
                <div className="comparison-eyebrow">
                  <div className="comparison-dot" />
                  <span className="comparison-label">对话式使用</span>
                </div>
                <ul className="comparison-list">
                  {BEFORE_ITEMS.map((item) => (
                    <li className="comparison-list-item" key={item}>
                      <span className="comparison-icon">
                        <X size={11} weight="bold" />
                      </span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="comparison-side is-after">
                <div className="comparison-eyebrow">
                  <div className="comparison-dot" />
                  <span className="comparison-label">工作流式运行</span>
                </div>
                <ul className="comparison-list">
                  {AFTER_ITEMS.map((item, i) => (
                    <li
                      className={`comparison-list-item ${i < 2 ? "is-highlight" : ""}`}
                      key={item}
                    >
                      <span className="comparison-icon">
                        <CheckCircle size={11} weight="bold" />
                      </span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

/* ─── Method ──────────────────────────────────────────────────────────────── */
function Method() {
  const [active, setActive] = useState(0);
  const step = METHOD_STEPS[active];

  return (
    <section id="method" className="section method-section" data-theme="gray">
      {/* Animated Grid Background */}
      <AnimatedGridPattern
        numSquares={30}
        maxOpacity={0.04}
        duration={3}
        className={cn(
          "absolute inset-x-0 inset-y-[-30%] h-[160%] skew-y-0",
          "[mask-image:radial-gradient(600px_circle_at_center,white,transparent)]"
        )}
      />
      <div className="container" style={{ position: "relative", zIndex: 1 }}>
        <Reveal>
          <div className="section-label">
            <div className="section-label-line" />
            系统架构
          </div>
          <h2 style={{ marginBottom: "16px" }}>四个节点，<br />构成完整的交付闭环。</h2>
          <p className="section-sub" style={{ marginBottom: "48px" }}>
            每个节点职责独立、记录可查。领域知识可以替换，底层编排的逻辑保持稳定。<br />
            <em className="method-emphasis">法律只是第一个装进这套底座的领域知识。</em>
          </p>
        </Reveal>

        <div className="method-layout">
          <div className="method-nav" role="tablist" aria-label="架构节点">
            {METHOD_STEPS.map((s, i) => (
              <button
                key={s.title}
                type="button"
                className={`method-step ${active === i ? "is-active" : ""}`}
                onClick={() => setActive(i)}
                onMouseEnter={() => setActive(i)}
                role="tab"
                aria-selected={active === i}
              >
                <span className="step-ordinal">0{i + 1}</span>
                <div className="step-content">
                  <strong>{s.title}</strong>
                  <small>{s.sub}</small>
                </div>
                <CaretRight size={14} className="step-arrow" />
              </button>
            ))}
          </div>

          <div key={active} className="method-detail">
            <div className="method-detail-mark">{step.icon}</div>
            <span className="method-detail-eyebrow">节点详情</span>
            <h3>{step.title}</h3>
            <p>{step.body}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ─── Video Player (per-scene) ────────────────────────────────────────────── */
function fmt(v: number) {
  if (!Number.isFinite(v)) return "0:00";
  const m = Math.floor(v / 60);
  const s = Math.floor(v % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function ScenePlayer({
  src,
  posterLabel,
  posterSub,
}: {
  src: string | null;
  posterLabel: string;
  posterSub: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loaded, setLoaded] = useState(false);

  // Lazy load: attach src via IntersectionObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { setLoaded(true); obs.disconnect(); }
    }, { threshold: 0.1 });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const toggle = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) { await v.play(); setPlaying(true); }
    else { v.pause(); setPlaying(false); }
  };

  const seek = (val: string) => {
    const v = videoRef.current;
    if (!v || !duration) return;
    v.currentTime = (Number(val) / 100) * duration;
    setProgress(Number(val));
  };

  const fullscreen = () => {
    const el = videoRef.current?.parentElement;
    if (el?.requestFullscreen) void el.requestFullscreen();
  };

  if (!src) {
    return (
      <div className="demo-player demo-player-placeholder" ref={containerRef}>
        <div className="demo-placeholder-inner">
          <div className="demo-placeholder-icon">
            <Sparkle size={36} weight="duotone" />
          </div>
          <strong>{posterLabel}</strong>
          <p>{posterSub}</p>
          <a href={appLoginUrl} className="demo-placeholder-cta">
            进入平台体验
            <ArrowRight size={14} weight="bold" />
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="demo-player" ref={containerRef} style={{ position: "relative" }}>
      <video
        ref={videoRef}
        src={loaded ? src : undefined}
        preload="none"
        playsInline
        onClick={toggle}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (v.duration) setProgress((v.currentTime / v.duration) * 100);
        }}
      />

      {!playing && (
        <button type="button" className="player-poster" onClick={toggle} aria-label="播放演示视频">
          <span className="poster-copy">
            <strong>{posterLabel}</strong>
            <small>{posterSub}</small>
          </span>
          <span className="poster-play">
            <Play size={28} weight="fill" />
          </span>
        </button>
      )}

      <div className="player-controls">
        <button type="button" onClick={toggle} aria-label={playing ? "暂停" : "播放"}>
          {playing ? <Pause size={15} weight="fill" /> : <Play size={15} weight="fill" />}
        </button>
        <input
          type="range"
          min="0"
          max="100"
          value={progress}
          onChange={(e) => seek(e.currentTarget.value)}
          aria-label="进度"
        />
        <span>
          {duration ? `${fmt(((progress || 0) / 100) * duration)} / ${fmt(duration)}` : "准备播放"}
        </span>
        <button type="button" onClick={fullscreen} aria-label="全屏">
          <ArrowsOutSimple size={14} weight="bold" />
        </button>
      </div>

      {/* BorderBeam on the video container */}
      <BorderBeam
        size={200}
        duration={8}
        colorFrom="#e8a857"
        colorTo="#52a088"
        borderWidth={1.5}
      />
    </div>
  );
}

/* ─── Demo ────────────────────────────────────────────────────────────────── */
function Demo() {
  const [active, setActive] = useState(0);
  const current = DEMO_CASES[active];

  return (
    <section id="demo" className="section demo-section" data-theme="dark">
      <div className="container">
        <Reveal>
          <div className="section-label">
            <div className="section-label-line" />
            第一站：法律 IP 工作流
          </div>
          <h2 style={{ marginBottom: "16px" }}>法律 IP 是第一站，<br />验证的是底座的能力。</h2>
          <p className="section-sub" style={{ marginBottom: "12px" }}>
            长文档、专业术语、强合规要求——这是要求最严苛的专业场景。在此运行稳定的架构，适用于一切文档密集型工作。
          </p>
          <p className="section-sub-note">
            这是我们把编排底座装进的第一个行业场景，而非公司业务的全部。
          </p>
        </Reveal>

        {/* Tab selector */}
        <Reveal delay={60}>
          <div className="demo-tabs" role="tablist" aria-label="使用场景">
            {DEMO_CASES.map((c, i) => (
              <button
                key={c.title}
                type="button"
                className={`demo-tab ${active === i ? "is-active" : ""}`}
                onClick={() => setActive(i)}
                role="tab"
                aria-selected={active === i}
              >
                <span className="demo-tab-icon">{c.icon}</span>
                <span className="demo-tab-label">{c.title}</span>
                {c.badge === "实机演示" && <span className="demo-tab-badge">实机</span>}
              </button>
            ))}
          </div>
        </Reveal>

        <div className="demo-content">
          {/* Left: scenario info */}
          <Reveal className="demo-info-col">
            <div className="demo-scenario-card" key={current.title}>
              <div className="demo-scenario-tagline">
                <span className="demo-scenario-tagline-icon">{current.icon}</span>
                <span>{current.tagline}</span>
              </div>

              <div className="demo-compare">
                <div className="demo-compare-col is-before">
                  <div className="demo-compare-label">
                    <X size={11} weight="bold" />
                    原有模式
                  </div>
                  <p>{current.before}</p>
                </div>
                <div className="demo-compare-col is-after">
                  <div className="demo-compare-label">
                    <CheckCircle size={11} weight="bold" />
                    FlowMind 方式
                  </div>
                  <p>{current.after}</p>
                </div>
              </div>

              <div className="demo-scenario-footer">
                <a href={appLoginUrl} className="demo-scenario-cta">
                  体验此功能
                  <ArrowRight size={13} weight="bold" />
                </a>
              </div>
            </div>

            <p className="scenario-note">
              同一套架构正向财税、合规、研究报告等领域延伸。
            </p>
          </Reveal>

          {/* Right: video player */}
          <Reveal delay={100} className="demo-video-col">
            <ScenePlayer
              key={current.title}
              src={current.video}
              posterLabel={current.posterLabel}
              posterSub={current.posterSub}
            />
          </Reveal>
        </div>
      </div>
    </section>
  );
}

/* ─── Trust ───────────────────────────────────────────────────────────────── */
function Trust() {
  return (
    <section id="trust" className="section trust-section" data-theme="light">
      <div className="container">
        <Reveal>
          <div className="section-label">
            <div className="section-label-line" />
            合规与安全
          </div>
          <h2 style={{ marginBottom: "16px" }}>采购层面的信任，<br />需要被清晰描述。</h2>
          <p className="section-sub" style={{ marginBottom: "52px" }}>
            安全与合规不是附加条款，而是系统设计的基础约束。以下是 FlowMind 在企业部署中的核心承诺。
          </p>
        </Reveal>

        <div className="trust-grid">
          {TRUST_ITEMS.map((item, i) => (
            <Reveal key={item.title} delay={i * 60}>
              <article className="trust-card">
                <div className="trust-icon">{item.icon}</div>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </article>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ─── WeChat QR Modal ──────────────────────────────────────────────────────── */
function WeChatModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, []);

  return (
    <div
      className="wechat-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="添加微信"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="wechat-modal">
        <button
          type="button"
          className="wechat-modal-close"
          onClick={onClose}
          aria-label="关闭"
        >
          <X size={16} weight="bold" />
        </button>

        <div className="wechat-modal-header">
          <div className="wechat-modal-icon">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
              <path d="M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 0 1 .213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 0 0 .167-.054l1.903-1.114a.864.864 0 0 1 .717-.098 10.16 10.16 0 0 0 2.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.882-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178A1.17 1.17 0 0 1 4.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178 1.17 1.17 0 0 1-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 0 1 .598.082l1.584.926a.272.272 0 0 0 .14.045.245.245 0 0 0 .243-.247c0-.06-.024-.12-.04-.177l-.325-1.233a.492.492 0 0 1-.019-.145.49.49 0 0 1 .177-.554A5.65 5.65 0 0 0 24 15.506c0-3.232-2.922-5.752-7.062-5.648zm-3.318 2.981a.979.979 0 0 1 .968.978.979.979 0 0 1-.968.979.979.979 0 0 1-.969-.979.979.979 0 0 1 .969-.978zm6.596 0a.979.979 0 0 1 .969.978.979.979 0 0 1-.969.979.979.979 0 0 1-.969-.979.979.979 0 0 1 .969-.978z"/>
            </svg>
          </div>
          <div>
            <strong className="wechat-modal-title">扫码添加微信</strong>
            <span className="wechat-modal-subtitle">FlowMind 商务 · Hans</span>
          </div>
        </div>

        <div className="wechat-modal-qr">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/wechat-qr.png" alt="FlowMind 微信二维码" />
        </div>

        <div className="wechat-modal-footer">
          <p>打开微信 → 扫一扫 → 添加好友</p>
          <span>微信号 / QQ：1966961967</span>
        </div>
      </div>
    </div>
  );
}

/* ─── Contact ─────────────────────────────────────────────────────────────── */
function Contact() {
  const [showQR, setShowQR] = useState(false);

  return (
    <>
      <section id="contact" className="section contact-section" data-theme="dark">
        <div className="container">
          <Reveal>
            <div className="contact-panel">
              <div className="contact-panel-bg" />
              <div className="contact-panel-content">
                <div className="contact-label">
                  <Scales size={14} weight="duotone" />
                  开始使用
                </div>
                <h2>你的行业里，那些只能靠人工把内容粘贴进 AI 的流程，<em>我们来重构。</em></h2>
                <p>
                  已有账号可直接进入平台。希望探讨特定行业场景或私有化部署方案，欢迎联系我们的团队。
                </p>
                <div className="contact-actions">
                  <a href={appLoginUrl} className="button-primary on-dark">
                    <span>进入平台</span>
                    <span className="button-icon">
                      <SignIn size={16} weight="bold" />
                    </span>
                  </a>
                  <a href="mailto:liusi2025flowmind@gmail.com" className="button-ghost-light">
                    <Envelope size={15} />
                    联系团队
                  </a>
                </div>
              </div>

              <div className="contact-info-card">
                <div className="contact-info-details">
                  <div className="contact-info-item">
                    <small>业务咨询</small>
                    <span>15360710550</span>
                    <span>liusi2025flowmind@gmail.com</span>
                  </div>
                  <div className="contact-info-item">
                    <small>技术支持</small>
                    <span>1966961967@qq.com</span>
                  </div>
                </div>

                <button
                  type="button"
                  className="wechat-trigger-btn"
                  onClick={() => setShowQR(true)}
                >
                  <span className="wechat-trigger-icon">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                      <path d="M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 0 1 .213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 0 0 .167-.054l1.903-1.114a.864.864 0 0 1 .717-.098 10.16 10.16 0 0 0 2.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.882-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178A1.17 1.17 0 0 1 4.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178 1.17 1.17 0 0 1-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 0 1 .598.082l1.584.926a.272.272 0 0 0 .14.045.245.245 0 0 0 .243-.247c0-.06-.024-.12-.04-.177l-.325-1.233a.492.492 0 0 1-.019-.145.49.49 0 0 1 .177-.554A5.65 5.65 0 0 0 24 15.506c0-3.232-2.922-5.752-7.062-5.648zm-3.318 2.981a.979.979 0 0 1 .968.978.979.979 0 0 1-.968.979.979.979 0 0 1-.969-.979.979.979 0 0 1 .969-.978zm6.596 0a.979.979 0 0 1 .969.978.979.979 0 0 1-.969.979.979.979 0 0 1-.969-.979.979.979 0 0 1 .969-.978z"/>
                    </svg>
                  </span>
                  <span className="wechat-trigger-text">
                    <strong>扫码添加微信</strong>
                    <small>商务咨询 · 技术对接</small>
                  </span>
                  <span className="wechat-trigger-arrow">
                    <CaretRight size={14} weight="bold" />
                  </span>
                </button>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {showQR && <WeChatModal onClose={() => setShowQR(false)} />}
    </>
  );
}


/* ─── Footer ──────────────────────────────────────────────────────────────── */
function Footer() {
  return (
    <footer className="footer" data-theme="dark">
      <div className="container footer-inner">
        <div className="footer-brand-col">
          <a href={appLoginUrl} className="footer-brand brand-link">
            <span className="brand-mark">FM</span>
            <span style={{ fontWeight: 700, fontSize: "0.9rem" }}>FlowMind</span>
          </a>
          <p className="footer-tagline">多模型编排 · 工作流重构</p>
        </div>

        <div className="footer-links-col">
          <div className="footer-links-group">
            <strong>产品</strong>
            <nav aria-label="产品导航">
              {NAV_LINKS.map(({ href, label }) => (
                <a key={href} href={href}>{label}</a>
              ))}
            </nav>
          </div>
          <div className="footer-links-group">
            <strong>联系</strong>
            <nav aria-label="联系导航">
              <a href="mailto:liusi2025flowmind@gmail.com">邮件联系</a>
              <a href={appLoginUrl}>进入平台</a>
            </nav>
          </div>
        </div>
      </div>
      <div className="footer-bar">
        <div className="container">
          <span>© 2025 FlowMind. All rights reserved.</span>
          <span>同样的底座，正在进入财税等更多领域。</span>
        </div>
      </div>
    </footer>
  );
}

/* ─── Page ────────────────────────────────────────────────────────────────── */
export default function LandingPage() {
  const [isNavigating, setIsNavigating] = useState(false);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest('a');
      if (target && target.getAttribute('href') === appLoginUrl) {
        e.preventDefault();
        setIsNavigating(true);
        setTimeout(() => {
          window.location.href = appLoginUrl;
        }, 50);
      }
    };
    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, []);

  return (
    <>
      <Nav />
      <main>
        <Hero />
        <About />
        <Method />
        <Demo />
        <Trust />
        <Contact />
      </main>
      <Footer />
      {isNavigating && (
        <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(255,255,255,0.7)", backdropFilter: "blur(6px)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
          <div style={{ width: 36, height: 36, border: "3px solid rgba(0,0,0,0.1)", borderTopColor: "var(--accent, #0066FF)", borderRadius: "50%", animation: "fm-spin 1s linear infinite" }} />
          <style>{`@keyframes fm-spin { 100% { transform: rotate(360deg); } }`}</style>
          <div style={{ marginTop: 20, color: "#111", fontWeight: 600, fontSize: 16 }}>正在进入工作台...</div>
          <div style={{ marginTop: 8, color: "#666", fontSize: 14 }}>首次加载资源可能需要几秒钟，请耐心等待</div>
        </div>
      )}
    </>
  );
}
