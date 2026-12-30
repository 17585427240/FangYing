using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

static class IconBuilder {
    static void Shape(Graphics g,string color,params float[] xy) {
        var points=new PointF[xy.Length/2];
        for(int i=0;i<points.Length;i++) points[i]=new PointF(xy[2*i],xy[2*i+1]);
        using(var b=new SolidBrush(ColorTranslator.FromHtml(color))) g.FillPolygon(b,points);
    }
    static byte[] Draw(int size) {
        using(var img=new Bitmap(size,size,PixelFormat.Format32bppArgb))
        using(var g=Graphics.FromImage(img))
        using(var dst=new MemoryStream()) {
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.ScaleTransform(size/42f,size/42f);
            using(var bg=new GraphicsPath())
            using(var brush=new SolidBrush(Color.FromArgb(26,29,32))) {
                bg.AddArc(1,1,16,16,180,90);
                bg.AddArc(25,1,16,16,270,90);
                bg.AddArc(25,25,16,16,0,90);
                bg.AddArc(1,25,16,16,90,90);
                bg.CloseFigure();g.FillPath(brush,bg);
            }
            g.TranslateTransform(4,3);
            Shape(g,"#A1F4CD",17,1,32,9.5f,17,18.2f,2,9.5f);
            Shape(g,"#52BF94",2,12.6f,8,16.1f,8,23.4f,15.6f,27.8f,15.6f,34.9f,2,27);
            Shape(g,"#79E4B3",32,12.6f,18.4f,20.5f,18.4f,34.9f,32,27);
            Shape(g,"#7BE7B7",15.6f,20.5f,15.6f,24.8f,10.8f,22.1f,10.8f,17.7f);
            img.Save(dst,ImageFormat.Png);return dst.ToArray();
        }
    }
    public static void Main(){
        int[] sizes={16,20,24,32,40,48,64,96,128,256};
        byte[][] icons=Array.ConvertAll(sizes,Draw);
        using(var w=new BinaryWriter(File.Create("studio.ico"))) {
            w.Write((ushort)0);w.Write((ushort)1);w.Write((ushort)sizes.Length);
            int offset=6+16*sizes.Length;
            for(int i=0;i<sizes.Length;i++){
                w.Write((byte)sizes[i]);w.Write((byte)sizes[i]);w.Write((ushort)0);
                w.Write((ushort)1);w.Write((ushort)32);
                w.Write(icons[i].Length);w.Write(offset);offset+=icons[i].Length;
            }
            foreach(var bytes in icons) w.Write(bytes);
        }
    }
}
